import 'dotenv/config';
import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  initializeGatewayCheckout,
  verifyFlutterwaveWebhookSignature,
  verifyGatewayTransaction,
  verifyPaystackWebhookSignature,
} from './server/payments.ts';
import { createStorageAdapter } from './server/pooled/adapters/factory.ts';
import {
  isEncryptionKeyEnvConfigured,
  validateRemoteEndpointUrl,
  validateSftpHost,
} from './server/pooled/credentialVault.ts';
import {
  completeResumableUpload,
  deletePooledFile,
  downloadPooledFile,
  ensureSkyVaultPaidAccountIfEligible,
  initResumableUpload,
  migrateAccountFiles,
  PoolFullError,
  saveResumableUploadPart,
  SkyVaultPaidAccessError,
  startPooledSyncScheduler,
  syncAllPooledAccountsForUser,
  syncPooledAccountUsage,
  uploadPooledFileBuffer,
} from './server/pooled/overflowEngine.ts';
import { pooledStore } from './server/pooled/pooledStore.ts';
import {
  getMaxFreeAccountsPerProvider,
  isSkyVaultS3Configured,
  isStarterS3Configured,
  isStarterStorageEnabled,
  POOLED_ALL_PROVIDER_PRESETS,
  type PooledProviderCredentials,
  type PooledProviderType,
  type PooledS3Preset,
} from './server/pooled/types.ts';
import { getProviderAdapter } from './server/providers/adapters.ts';
import { getProviderDefinition, listProviderDefinitions } from './server/providers/registry.ts';
import { checkSviRateLimit, runSviChat } from './server/sviEngine.ts';
import { workspaceStore } from './server/workspaceStore.ts';
import type {
  CloudProvider,
  DrawerSlug,
  FileLocationProvider,
  PaymentGateway,
  PlanId,
  ProfileRecord,
  ThemePreference,
} from './src/types/skyvault.ts';

function resolveAppOrigin(req: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && configured !== 'MY_APP_URL') {
    return configured.replace(/\/$/, '');
  }
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
}

function createSlidingWindowLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, number[]>();
  return (key: string): boolean => {
    const now = Date.now();
    const valid = (buckets.get(key) ?? []).filter((ts) => now - ts < windowMs);
    if (valid.length >= maxRequests) {
      buckets.set(key, valid);
      return false;
    }
    valid.push(now);
    buckets.set(key, valid);
    if (buckets.size > 5000) {
      for (const [k, list] of buckets.entries()) {
        if (list.every((ts) => now - ts >= windowMs)) {
          buckets.delete(k);
        }
      }
    }
    return true;
  };
}

const authRateLimit = createSlidingWindowLimiter(25, 60_000);
const pooledConnectRateLimit = createSlidingWindowLimiter(20, 60_000);
const uploadRateLimit = createSlidingWindowLimiter(180, 60_000);

function extractBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined;
  const token = authHeader.slice(7).trim();
  return token || undefined;
}

function requireUserSession(req: Request, res: Response): ProfileRecord | null {
  try {
    const token = extractBearerToken(req);
    return workspaceStore.resolveRequestUser(token);
  } catch (err) {
    const status = (err as Error & { statusCode?: number }).statusCode ?? 401;
    res.status(status).json({ error: err instanceof Error ? err.message : 'Authentication required.' });
    return null;
  }
}

function requireWorkspaceSession(req: Request, res: Response): ProfileRecord | null {
  const token = extractBearerToken(req);
  if (token) {
    const verified = workspaceStore.verifySession(token);
    if (verified) return verified;
    if (workspaceStore.verifyAdminSession(token)) {
      return workspaceStore.getWorkspace().profile;
    }
  }
  res.status(401).json({ error: 'Authentication required to access workspace data.' });
  return null;
}

/* ==========================================================================
   ZOD VALIDATION SCHEMAS FOR POOLED & AUTH INPUTS
   ========================================================================== */
const pooledS3CredsSchema = z.object({
  kind: z.literal('s3'),
  preset: z.enum(['cloudflare_r2', 'backblaze_b2', 'storj', 'tigris', 's3_custom']),
  endpoint: z.string().trim().min(8).max(512),
  region: z.string().trim().max(64).optional().default('auto'),
  bucket: z.string().trim().min(1).max(128),
  accessKeyId: z.string().trim().min(2).max(256),
  secretAccessKey: z.string().min(4).max(512),
  forcePathStyle: z.boolean().optional(),
});

const pooledMegaCredsSchema = z.object({
  kind: z.literal('mega'),
  email: z.string().trim().email().max(160),
  password: z.string().min(1).max(256),
});

const pooledWebDavCredsSchema = z.object({
  kind: z.literal('webdav'),
  url: z.string().trim().min(8).max(512),
  username: z.string().trim().min(1).max(160),
  password: z.string().min(1).max(256),
  basePath: z.string().trim().max(256).optional(),
});

const pooledSftpCredsSchema = z
  .object({
    kind: z.literal('sftp'),
    host: z.string().trim().min(2).max(255),
    port: z.coerce.number().int().min(1).max(65535).default(22),
    username: z.string().trim().min(1).max(128),
    password: z.string().max(256).optional(),
    privateKey: z.string().max(16_384).optional(),
    basePath: z.string().trim().max(256).optional(),
  })
  .refine((v) => Boolean(v.password || v.privateKey), {
    message: 'Provide either an SFTP password or PEM private key.',
  });

const pooledCredsSchema = z.discriminatedUnion('kind', [
  pooledS3CredsSchema,
  pooledMegaCredsSchema,
  pooledWebDavCredsSchema,
  pooledSftpCredsSchema,
]);

function validatePooledCredentials(rawCreds: unknown): PooledProviderCredentials {
  const parsed = pooledCredsSchema.safeParse(rawCreds);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message || 'Invalid storage credentials.');
  }
  const creds = parsed.data;
  if (creds.kind === 's3') {
    validateRemoteEndpointUrl(creds.endpoint);
    return {
      kind: 's3',
      preset: creds.preset,
      endpoint: creds.endpoint,
      region: creds.region || 'auto',
      bucket: creds.bucket,
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      forcePathStyle: creds.forcePathStyle ?? true,
    };
  }
  if (creds.kind === 'webdav') {
    validateRemoteEndpointUrl(creds.url);
    return {
      kind: 'webdav',
      url: creds.url,
      username: creds.username,
      password: creds.password,
      basePath: creds.basePath || '/skyvault',
    };
  }
  if (creds.kind === 'sftp') {
    const cleanHost = validateSftpHost(creds.host);
    return {
      kind: 'sftp',
      host: cleanHost,
      port: creds.port,
      username: creds.username,
      password: creds.password || undefined,
      privateKey: creds.privateKey || undefined,
      basePath: creds.basePath || '/skyvault',
    };
  }
  return {
    kind: 'mega',
    email: creds.email,
    password: creds.password,
  };
}

const connectPooledAccountBodySchema = z.object({
  label: z.string().trim().min(1).max(80),
  quotaBytes: z.coerce.number().finite().min(1024).max(1024 ** 5),
  credentials: z.unknown(),
  slotAccountId: z.string().trim().max(128).optional(),
  allowNewSeparate: z.boolean().optional(),
});

const patchPooledAccountBodySchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  quotaBytes: z.coerce.number().finite().min(1024).max(1024 ** 5).optional(),
  priority: z.coerce.number().int().min(1).max(500).optional(),
  disabled: z.boolean().optional(),
  move: z.enum(['up', 'down']).optional(),
});

const initResumableUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(240),
  mimeType: z.string().trim().max(160).optional().default('application/octet-stream'),
  drawerSlug: z.enum(['photos', 'videos', 'music', 'documents', 'other']).optional(),
  totalSize: z.coerce.number().int().min(0).max(50 * 1024 * 1024 * 1024),
  chunkSize: z.coerce.number().int().min(1024 * 1024).max(16 * 1024 * 1024).optional(),
});

function logStartupEnvironmentStatus(): void {
  const starterFlag = isStarterStorageEnabled();
  const starterCreds = isStarterS3Configured();
  const checks = [
    `EncryptionVault=${isEncryptionKeyEnvConfigured() ? 'ENV' : 'RUNTIME_FILE'}`,
    `GeminiSVI=${process.env.GEMINI_API_KEY?.trim() ? 'READY' : 'UNSET'}`,
    `Paystack=${process.env.PAYSTACK_SECRET_KEY?.trim() ? 'READY' : 'UNSET'}`,
    `SkyVaultPaidS3=${isSkyVaultS3Configured() ? 'READY' : 'DISABLED'}`,
    `StarterStorage=${starterFlag ? (starterCreds ? 'READY' : 'MISSING_CREDS') : 'DISABLED'}`,
    `MaxAccountsPerProvider=${getMaxFreeAccountsPerProvider()}`,
    `Supabase=${process.env.VITE_SUPABASE_URL?.trim() && process.env.VITE_SUPABASE_ANON_KEY?.trim() ? 'CONFIGURED' : 'LOCAL_STORE'}`,
  ];
  console.log(`[SkyVault Startup] ${checks.join(' | ')}`);
  if (starterFlag && !starterCreds) {
    console.warn(
      '[SkyVault WARNING] STARTER_STORAGE_ENABLED=true but STARTER_S3_ENDPOINT/BUCKET/ACCESS_KEY/SECRET_KEY are missing. Starter bucket will remain inactive until configured.',
    );
  }
  if (
    process.env.NODE_ENV === 'production' &&
    (!process.env.VITE_SUPABASE_URL?.trim() || !process.env.SUPABASE_SERVICE_ROLE_KEY?.trim())
  ) {
    console.warn(
      '[SkyVault WARNING] Running in production with local .skyvault-data JSON persistence. Configure VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for managed Postgres persistence.',
    );
  }
}

async function startServer() {
  logStartupEnvironmentStatus();
  const app = express();
  const port = Number(process.env.PORT ?? 3000);

  app.set('trust proxy', true);

  // Request-ID & single-line structured HTTP observability (never logs auth headers or credentials)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = crypto.randomUUID();
    const startMs = Date.now();
    (req as Request & { requestId?: string }).requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    res.on('finish', () => {
      if (req.originalUrl.startsWith('/api/')) {
        const cleanPath = req.originalUrl.split('?')[0];
        console.log(
          `[HTTP] ${JSON.stringify({
            requestId,
            method: req.method,
            path: cleanPath,
            status: res.statusCode,
            ms: Date.now() - startMs,
          })}`,
        );
      }
    });

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "frame-ancestors 'self' https://aistudio.google.com https://*.google.com https://*.googleusercontent.com",
    );

    // Strict origin CORS (never wildcard '*' on authenticated APIs)
    const origin = req.headers.origin;
    if (origin) {
      const appUrl = process.env.APP_URL?.trim();
      const allowed =
        origin === appUrl ||
        /^https?:\/\/localhost(?::\d+)?$/i.test(origin) ||
        /^https?:\/\/127\.0\.0\.1(?::\d+)?$/i.test(origin) ||
        /^https:\/\/[a-z0-9.-]+\.run\.app$/i.test(origin) ||
        /^https:\/\/aistudio\.google\.com$/i.test(origin);
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      }
      if (req.method === 'OPTIONS') {
        res.status(allowed ? 204 : 403).end();
        return;
      }
    }
    next();
  });

  app.use(
    express.json({
      limit: '25mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'sky-vault' });
  });

  app.get('/api/auth/bootstrap', (_req: Request, res: Response) => {
    const supabaseConfigured = Boolean(
      process.env.VITE_SUPABASE_URL?.trim() && process.env.VITE_SUPABASE_ANON_KEY?.trim(),
    );
    res.json({
      mode: supabaseConfigured ? 'supabase' : 'demo',
      supabase_configured: supabaseConfigured,
    });
  });

  /* ==========================================================================
     AUTH & SESSION ENDPOINTS
     ========================================================================== */
  app.post('/api/auth/register', (req: Request, res: Response) => {
    if (!authRateLimit(`reg:${req.ip || 'anon'}`)) {
      res.status(429).json({ error: 'Too many registration attempts. Please wait a minute.' });
      return;
    }
    try {
      const fullName = typeof req.body?.full_name === 'string' ? req.body.full_name : '';
      const email = typeof req.body?.email === 'string' ? req.body.email : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const themePref = req.body?.theme_preference as ThemePreference | undefined;
      const result = workspaceStore.registerAccount({
        full_name: fullName,
        email,
        password,
        theme_preference: themePref,
      });
      res.status(201).json(result);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to create account',
      });
    }
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    if (!authRateLimit(`login:${req.ip || 'anon'}`)) {
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait a minute.' });
      return;
    }
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const result = workspaceStore.loginAccount({ email, password });
      res.json(result);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 401;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Invalid email or password',
      });
    }
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (token) {
      workspaceStore.logoutSession(token);
    }
    res.json({ signed_out: true });
  });

  app.post('/api/auth/forgot-password', async (req: Request, res: Response) => {
    if (!authRateLimit(`fp:${req.ip || 'anon'}`)) {
      res.status(429).json({ error: 'Too many reset requests. Please wait a minute.' });
      return;
    }
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email : '';
      const result = await workspaceStore.requestUserPasswordReset(email);
      res.json(result);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to process password reset request',
      });
    }
  });

  app.post('/api/auth/reset-password', (req: Request, res: Response) => {
    if (!authRateLimit(`rp:${req.ip || 'anon'}`)) {
      res.status(429).json({ error: 'Too many password reset attempts. Please wait a minute.' });
      return;
    }
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email : '';
      const resetCode = typeof req.body?.reset_code === 'string' ? req.body.reset_code : '';
      const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';
      const result = workspaceStore.confirmUserPasswordReset({
        email,
        reset_code: resetCode,
        new_password: newPassword,
      });
      res.json(result);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to reset password',
      });
    }
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    res.json({ profile });
  });

  app.delete('/api/auth/account', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const result = workspaceStore.deleteUserAccount(profile.user_id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete account' });
    }
  });

  app.post('/api/auth/supabase-session', async (req: Request, res: Response) => {
    if (!authRateLimit(`supa:${req.ip || 'anon'}`)) {
      res.status(429).json({ error: 'Too many authentication attempts. Please wait a minute.' });
      return;
    }
    try {
      const supabaseUrl = process.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '');
      const apiKey =
        process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || process.env.VITE_SUPABASE_ANON_KEY?.trim();
      if (!supabaseUrl || !apiKey) {
        res.status(428).json({ error: 'Supabase authentication is not configured on the server.' });
        return;
      }

      const supabaseToken =
        extractBearerToken(req) ||
        (typeof req.body?.access_token === 'string' ? req.body.access_token.trim() : '');
      if (!supabaseToken) {
        res.status(401).json({ error: 'Supabase access token is required.' });
        return;
      }

      const verifyResp = await fetch(`${supabaseUrl}/auth/v1/user`, {
        method: 'GET',
        headers: {
          apikey: apiKey,
          Authorization: `Bearer ${supabaseToken}`,
        },
        signal: AbortSignal.timeout(8000),
      });

      if (!verifyResp.ok) {
        res.status(401).json({ error: 'Invalid or expired Supabase session token.' });
        return;
      }

      const supaUser = (await verifyResp.json()) as {
        id?: string;
        email?: string;
        user_metadata?: { full_name?: string; name?: string };
      };
      if (!supaUser?.id || !supaUser?.email) {
        res.status(401).json({ error: 'Verified Supabase user is missing email identity.' });
        return;
      }

      const fullName =
        supaUser.user_metadata?.full_name || supaUser.user_metadata?.name || undefined;
      const result = workspaceStore.syncSupabaseUser({
        user_id: supaUser.id,
        email: supaUser.email,
        full_name: fullName,
      });
      res.json(result);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to exchange Supabase session',
      });
    }
  });

  app.get('/api/workspace', (req: Request, res: Response) => {
    const profile = requireWorkspaceSession(req, res);
    if (!profile) return;
    res.json(workspaceStore.getWorkspace(profile.user_id));
  });

  app.patch('/api/profile/theme', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    const theme = req.body?.theme_preference as ThemePreference | undefined;
    if (!theme || !['light', 'dark', 'system'].includes(theme)) {
      res.status(400).json({ error: 'theme_preference must be light, dark, or system' });
      return;
    }
    const updated = workspaceStore.updateTheme(theme);
    res.json({ profile: updated });
  });

  /* ==========================================================================
     PROVIDER DISCOVERY & CREDENTIAL-BASED POOLED STORAGE ROUTES
     ========================================================================== */
  app.get('/api/providers', (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : '';
    const providers = listProviderDefinitions()
      .filter((p) => !category || category === 'all' || p.category === category)
      .filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.id.toLowerCase().includes(q),
      );
    res.json({ providers });
  });

  app.get('/api/pooled/presets', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    res.json({
      presets: POOLED_ALL_PROVIDER_PRESETS,
      skyvaultS3Configured: isSkyVaultS3Configured(),
      maxFreeAccountsPerProvider: getMaxFreeAccountsPerProvider(),
    });
  });

  app.get('/api/pooled/state', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    const starterQuota = workspaceStore.getStarterConfig().starter_quota_bytes;
    res.json({
      summary: pooledStore.getSummaryForUser(profile.user_id, starterQuota),
      accounts: pooledStore.listPublicAccountsForUser(profile.user_id),
      files: pooledStore.listFilesForUser(profile.user_id),
    });
  });

  app.post('/api/pooled/test', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    if (!pooledConnectRateLimit(`test:${profile.user_id}`)) {
      res.status(429).json({ error: 'Too many connection tests. Please wait a minute.' });
      return;
    }
    try {
      const creds = validatePooledCredentials(req.body?.credentials ?? req.body);
      const adapter = createStorageAdapter(creds);
      const result = await adapter.testConnection();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Connection probe failed',
      });
    }
  });

  app.post('/api/pooled/accounts', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    if (!pooledConnectRateLimit(`add:${profile.user_id}`)) {
      res.status(429).json({ error: 'Too many account connection requests. Please wait a minute.' });
      return;
    }
    try {
      const parsedBody = connectPooledAccountBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        res.status(400).json({ error: parsedBody.error.issues[0]?.message || 'Invalid account payload.' });
        return;
      }

      // Enforce Free tier 5-account / plan limit BEFORE connecting
      workspaceStore.assertAccountLimitAllowsConnection(
        parsedBody.data.slotAccountId,
        profile.user_id,
      );

      const creds = validatePooledCredentials(parsedBody.data.credentials);
      const adapter = createStorageAdapter(creds);
      const probe = await adapter.testConnection();
      if (!probe.ok) {
        res.status(400).json({ error: probe.message || 'Live storage probe failed.' });
        return;
      }

      let provider: PooledProviderType = 's3';
      let preset: PooledS3Preset | null = null;
      if (creds.kind === 's3') {
        provider = 's3';
        preset = creds.preset;
      } else if (creds.kind === 'mega') {
        provider = 'mega';
      } else if (creds.kind === 'webdav') {
        provider = 'webdav';
      } else if (creds.kind === 'sftp') {
        provider = 'sftp';
      }

      const detectedUsed = typeof probe.detectedUsedBytes === 'number' ? probe.detectedUsedBytes : 0;
      const quotaBytes =
        creds.kind === 'mega' && typeof probe.detectedTotalBytes === 'number' && probe.detectedTotalBytes > 0
          ? probe.detectedTotalBytes
          : parsedBody.data.quotaBytes;

      const added = pooledStore.addLinkedAccount({
        userId: profile.user_id,
        provider,
        preset,
        label: parsedBody.data.label,
        quotaBytes,
        usedBytes: detectedUsed,
        credentials: creds,
        slotAccountId: parsedBody.data.slotAccountId,
        allowNewSeparate: parsedBody.data.allowNewSeparate,
      });

      const warning = added.exceedsFreeProviderLimit
        ? `Notice: You now have multiple accounts for this provider (MAX_FREE_ACCOUNTS_PER_PROVIDER=${getMaxFreeAccountsPerProvider()}). Verify this complies with the provider's free-tier terms.`
        : null;

      res.status(201).json({
        account: added.account,
        exceedsFreeProviderLimit: added.exceedsFreeProviderLimit,
        warning,
        probeMessage: probe.message,
        accounts: pooledStore.listPublicAccountsForUser(profile.user_id),
        summary: pooledStore.getSummaryForUser(
          profile.user_id,
          workspaceStore.getStarterConfig().starter_quota_bytes,
        ),
      });
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      const code = (err as Error & { code?: string }).code;
      res.status(status).json({
        code,
        error: err instanceof Error ? err.message : 'Unable to link storage account',
      });
    }
  });

  app.patch('/api/pooled/accounts/:id', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const parsed = patchPooledAccountBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid account update.' });
        return;
      }
      const accountId = String(req.params.id);
      if (parsed.data.move) {
        pooledStore.reorderAccountPriority(accountId, profile.user_id, parsed.data.move);
      }
      if (typeof parsed.data.disabled === 'boolean') {
        pooledStore.setAccountDisabled(accountId, profile.user_id, parsed.data.disabled);
      }
      if (
        parsed.data.label !== undefined ||
        parsed.data.quotaBytes !== undefined ||
        parsed.data.priority !== undefined
      ) {
        pooledStore.updateAccountState(accountId, profile.user_id, {
          label: parsed.data.label,
          quotaBytes: parsed.data.quotaBytes,
          priority: parsed.data.priority,
        });
      }
      res.json({
        accounts: pooledStore.listPublicAccountsForUser(profile.user_id),
        summary: pooledStore.getSummaryForUser(profile.user_id),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update linked account' });
    }
  });

  app.post('/api/pooled/accounts/:id/test', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    if (!pooledConnectRateLimit(`retest:${profile.user_id}`)) {
      res.status(429).json({ error: 'Too many connection tests. Please wait a minute.' });
      return;
    }
    try {
      const accountId = String(req.params.id);
      const creds = pooledStore.getDecryptedCredentials(accountId, profile.user_id);
      const adapter = createStorageAdapter(creds, accountId);
      const result = await adapter.testConnection();
      pooledStore.updateAccountState(accountId, profile.user_id, {
        status: result.ok ? 'active' : 'error',
        statusMessage: result.ok ? null : result.message,
        usedBytes: typeof result.detectedUsedBytes === 'number' ? result.detectedUsedBytes : undefined,
        lastSyncedAt: new Date().toISOString(),
      });
      res.json({
        result,
        accounts: pooledStore.listPublicAccountsForUser(profile.user_id),
        summary: pooledStore.getSummaryForUser(profile.user_id),
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Account probe failed',
      });
    }
  });

  app.post('/api/pooled/accounts/:id/sync', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const account = await syncPooledAccountUsage(profile.user_id, String(req.params.id));
      res.json({
        account,
        summary: pooledStore.getSummaryForUser(profile.user_id),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Sync failed' });
    }
  });

  app.post('/api/pooled/accounts/:id/migrate', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const ent = workspaceStore.getEntitlements(profile.user_id);
      const out = await migrateAccountFiles(profile.user_id, String(req.params.id), ent);
      res.json({
        ...out,
        accounts: pooledStore.listPublicAccountsForUser(profile.user_id),
        files: pooledStore.listFilesForUser(profile.user_id),
        summary: pooledStore.getSummaryForUser(profile.user_id),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Migration failed' });
    }
  });

  app.delete('/api/pooled/accounts/:id', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const out = pooledStore.removeLinkedAccount(String(req.params.id), profile.user_id);
      res.json({
        ...out,
        accounts: pooledStore.listPublicAccountsForUser(profile.user_id),
        files: pooledStore.listFilesForUser(profile.user_id),
        summary: pooledStore.getSummaryForUser(profile.user_id),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Disconnect failed' });
    }
  });

  app.post('/api/pooled/sync-all', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const accounts = await syncAllPooledAccountsForUser(profile.user_id);
      res.json({
        accounts,
        summary: pooledStore.getSummaryForUser(profile.user_id),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Sync all failed' });
    }
  });

  app.patch('/api/pooled/settings', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const bodySchema = z.object({
        replicationEnabled: z.boolean().optional(),
        skyvaultOverflowEnabled: z.boolean().optional(),
      });
      const parsed = bodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid settings update.' });
        return;
      }
      if (parsed.data.skyvaultOverflowEnabled === true) {
        if (!isSkyVaultS3Configured()) {
          res.status(428).json({
            code: 'SKYVAULT_S3_NOT_CONFIGURED',
            error: 'SkyVault Paid S3 Storage is not configured in server secrets yet.',
          });
          return;
        }
        const ent = workspaceStore.getEntitlements(profile.user_id);
        ensureSkyVaultPaidAccountIfEligible(profile.user_id, ent, ent.vault_quota_bytes);
      }
      const settings = pooledStore.updateUserSettings(profile.user_id, parsed.data);
      res.json({
        settings,
        accounts: pooledStore.listPublicAccountsForUser(profile.user_id),
        summary: pooledStore.getSummaryForUser(profile.user_id),
      });
    } catch (err) {
      const status = err instanceof SkyVaultPaidAccessError ? 403 : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Unable to update settings' });
    }
  });

  app.post('/api/pooled/uploads/init', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    if (!uploadRateLimit(`upinit:${profile.user_id}`)) {
      res.status(429).json({ error: 'Upload rate limit exceeded. Please wait briefly.' });
      return;
    }
    try {
      const parsed = initResumableUploadSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid upload init payload.' });
        return;
      }
      const ent = workspaceStore.getEntitlements(profile.user_id);
      const session = initResumableUpload({
        userId: profile.user_id,
        fileName: parsed.data.fileName,
        mimeType: parsed.data.mimeType,
        drawerSlug: parsed.data.drawerSlug,
        totalSize: parsed.data.totalSize,
        chunkSize: parsed.data.chunkSize,
        eligibility: ent,
      });
      res.status(201).json({
        uploadId: session.uploadId,
        chunkSize: session.chunkSize,
        expiresAt: session.expiresAt,
      });
    } catch (err) {
      if (err instanceof PoolFullError) {
        res.status(409).json({ code: err.code, error: err.message });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to initialize upload' });
    }
  });

  app.put(
    '/api/pooled/uploads/:uploadId/part/:partIndex',
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    (req: Request, res: Response) => {
      const profile = requireUserSession(req, res);
      if (!profile) return;
      if (!uploadRateLimit(`uppart:${profile.user_id}`)) {
        res.status(429).json({ error: 'Upload chunk rate limit exceeded.' });
        return;
      }
      try {
        const uploadId = String(req.params.uploadId);
        const partIndex = Number.parseInt(String(req.params.partIndex), 10);
        const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
        const session = saveResumableUploadPart(profile.user_id, uploadId, partIndex, buf);
        res.json({
          uploadId: session.uploadId,
          partIndex,
          partsReceived: session.partsReceived,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to store chunk part' });
      }
    },
  );

  app.post('/api/pooled/uploads/:uploadId/complete', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const ent = workspaceStore.getEntitlements(profile.user_id);
      const record = await completeResumableUpload(profile.user_id, String(req.params.uploadId), ent);
      res.status(201).json({
        file: record,
        accounts: pooledStore.listPublicAccountsForUser(profile.user_id),
        files: pooledStore.listFilesForUser(profile.user_id),
        summary: pooledStore.getSummaryForUser(profile.user_id),
      });
    } catch (err) {
      if (err instanceof PoolFullError) {
        res.status(409).json({ code: err.code, error: err.message });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Upload completion failed' });
    }
  });

  app.delete('/api/pooled/uploads/:uploadId', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    pooledStore.deleteUploadSession(String(req.params.uploadId), profile.user_id);
    res.json({ aborted: true });
  });

  app.post('/api/pooled/upload', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    if (!uploadRateLimit(`updirect:${profile.user_id}`)) {
      res.status(429).json({ error: 'Upload rate limit exceeded.' });
      return;
    }
    try {
      const schema = z.object({
        name: z.string().trim().min(1).max(240),
        mimeType: z.string().trim().max(160).optional().default('application/octet-stream'),
        drawerSlug: z.enum(['photos', 'videos', 'music', 'documents', 'other']).optional(),
        contentBase64: z.string().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid upload payload.' });
        return;
      }
      const buffer = parsed.data.contentBase64
        ? Buffer.from(parsed.data.contentBase64, 'base64')
        : Buffer.from(`Sky Vault File: ${parsed.data.name}`, 'utf8');
      const ent = workspaceStore.getEntitlements(profile.user_id);
      const record = await uploadPooledFileBuffer({
        userId: profile.user_id,
        fileName: parsed.data.name,
        mimeType: parsed.data.mimeType,
        drawerSlug: parsed.data.drawerSlug,
        buffer,
        eligibility: ent,
      });
      res.status(201).json({
        file: record,
        accounts: pooledStore.listPublicAccountsForUser(profile.user_id),
        files: pooledStore.listFilesForUser(profile.user_id),
        summary: pooledStore.getSummaryForUser(profile.user_id),
      });
    } catch (err) {
      if (err instanceof PoolFullError) {
        res.status(409).json({ code: err.code, error: err.message });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Pooled upload failed' });
    }
  });

  app.get('/api/pooled/files/:id/download', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const out = await downloadPooledFile(profile.user_id, String(req.params.id));
      res.setHeader('Content-Type', out.mimeType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(out.fileName)}"`);
      if (out.size > 0) {
        res.setHeader('Content-Length', String(out.size));
      }
      await pipeline(out.stream, res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(404).json({ error: err instanceof Error ? err.message : 'Download failed' });
      }
    }
  });

  app.delete('/api/pooled/files/:id', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      await deletePooledFile(profile.user_id, String(req.params.id));
      res.json({
        deleted: true,
        accounts: pooledStore.listPublicAccountsForUser(profile.user_id),
        files: pooledStore.listFilesForUser(profile.user_id),
        summary: pooledStore.getSummaryForUser(profile.user_id),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  });

  /* ==========================================================================
     DIRECT CREDENTIAL CLOUD ACCOUNT ROUTES (BEARER REQUIRED)
     ========================================================================== */
  app.post('/api/cloud-accounts/connect-key', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const connectSchema = z.object({
        provider: z.enum(['cloudflare_r2', 'backblaze_b2', 'storj', 'tigris', 'mega', 'webdav', 'sftp']),
        key_id: z.string().trim().max(256).optional(),
        secret_key: z.string().trim().max(16_384).optional(),
        bucket: z.string().trim().max(128).optional(),
        region: z.string().trim().max(64).optional(),
        endpoint_url: z.string().trim().max(512).optional(),
        instance_url: z.string().trim().max(512).optional(),
        username: z.string().trim().max(160).optional(),
        account_label: z.string().trim().max(80).optional(),
      });
      const parsed = connectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Selected storage provider or credential payload is invalid.' });
        return;
      }
      const providerId = parsed.data.provider as CloudProvider;
      const def = getProviderDefinition(providerId);
      if (!def) {
        res.status(400).json({ error: 'Selected storage provider is not supported.' });
        return;
      }

      workspaceStore.assertAccountLimitAllowsConnection(undefined, profile.user_id);

      const keyId = typeof req.body?.key_id === 'string' ? req.body.key_id.trim() : '';
      const secretKey = typeof req.body?.secret_key === 'string' ? req.body.secret_key.trim() : '';
      const bucket = typeof req.body?.bucket === 'string' ? req.body.bucket.trim() : '';
      const region = typeof req.body?.region === 'string' ? req.body.region.trim() : 'auto';
      const endpointUrl = typeof req.body?.endpoint_url === 'string' ? req.body.endpoint_url.trim() : '';
      const instanceUrl = typeof req.body?.instance_url === 'string' ? req.body.instance_url.trim() : '';
      const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const accountLabel =
        typeof req.body?.account_label === 'string' && req.body.account_label.trim()
          ? req.body.account_label.trim()
          : def.name;

      const creds = {
        account_id: 'pending',
        user_id: profile.user_id,
        provider: providerId,
        auth_kind: def.auth_method as 's3_keys' | 'email_password' | 'webdav_auth' | 'sftp_auth',
        key_id: keyId || undefined,
        secret_key: secretKey || undefined,
        bucket: bucket || undefined,
        region: region || undefined,
        endpoint_url: endpointUrl || undefined,
        instance_url: instanceUrl || undefined,
        username: username || undefined,
      };

      const adapter = getProviderAdapter(providerId);
      const identity = await adapter.verifyAndFetchIdentity(creds);

      const account = workspaceStore.registerConnectedAccount({
        provider: providerId,
        account_label: accountLabel || identity.account_label || def.name,
        account_email: identity.account_email,
        external_account_id: identity.external_account_id,
        connection_source: 'live_api_key',
        quota_total_bytes: identity.quota_total_bytes,
        quota_used_bytes: identity.quota_used_bytes,
        granted_scopes: def.requested_scopes,
        token_expires_at: null,
        credentials: {
          auth_kind: creds.auth_kind,
          key_id: creds.key_id,
          secret_key: creds.secret_key,
          bucket: creds.bucket,
          region: creds.region,
          endpoint_url: creds.endpoint_url,
          instance_url: creds.instance_url,
          username: creds.username,
        },
      });

      res.status(201).json({ account });
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      const code = (err as Error & { code?: string }).code;
      res.status(status).json({
        code,
        error: err instanceof Error ? err.message : 'Unable to connect account',
      });
    }
  });

  app.post('/api/cloud-accounts/:id/sync', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const account = await workspaceStore.syncCloudAccountById(String(req.params.id));
      res.json({ account });
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      const code = (err as Error & { code?: string }).code;
      res.status(status).json({
        code,
        error: err instanceof Error ? err.message : 'Sync failed',
      });
    }
  });

  app.post('/api/cloud-accounts/:id/disconnect', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const account = await workspaceStore.disconnectCloudAccountById(String(req.params.id));
      res.json({ account });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Disconnect failed' });
    }
  });

  app.post('/api/cloud-accounts/:provider/:action', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const provider = String(req.params.provider) as CloudProvider;
      const action = String(req.params.action) as 'connect' | 'disconnect';
      if (!['connect', 'disconnect'].includes(action)) {
        res.status(400).json({ error: 'Action must be connect or disconnect' });
        return;
      }
      const account = workspaceStore.toggleCloudAccountConnection(provider, action);
      res.json({ account });
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      const code = (err as Error & { code?: string }).code;
      res.status(status).json({
        code,
        error: err instanceof Error ? err.message : 'Account operation failed',
      });
    }
  });

  /* ==========================================================================
     MY SKY VAULT NATIVE STORAGE ROUTES (BEARER REQUIRED)
     ========================================================================== */
  app.post('/api/native-storage/folders', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      const parentPath = typeof req.body?.parent_path === 'string' ? req.body.parent_path : '/';
      const folder = workspaceStore.createNativeFolder(name, parentPath);
      res.status(201).json({ folder });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create folder' });
    }
  });

  app.post('/api/native-storage/upload', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    if (!uploadRateLimit(`natup:${profile.user_id}`)) {
      res.status(429).json({ error: 'Upload rate limit exceeded.' });
      return;
    }
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      const folderPath = typeof req.body?.folder_path === 'string' ? req.body.folder_path : '/';
      const mimeType = typeof req.body?.mime_type === 'string' ? req.body.mime_type : 'application/octet-stream';
      const contentBase64 = typeof req.body?.content_base64 === 'string' ? req.body.content_base64 : '';
      const buffer = contentBase64
        ? Buffer.from(contentBase64, 'base64')
        : Buffer.from(`Sky Vault Native File: ${name}`, 'utf8');

      const file = workspaceStore.uploadNativeFile({
        name,
        folder_path: folderPath,
        mime_type: mimeType,
        content: buffer,
      });
      res.status(201).json({ file });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Native upload failed' });
    }
  });

  app.get('/api/native-storage/files/:id/download', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const { file, buffer } = workspaceStore.readNativeFile(String(req.params.id));
      res.setHeader('Content-Type', file.mime_type);
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.name)}"`);
      res.setHeader('X-Content-SHA256', file.sha256_checksum);
      res.send(buffer);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'File not found' });
    }
  });

  app.delete('/api/native-storage/files/:id', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const out = workspaceStore.deleteNativeFile(String(req.params.id));
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  });

  /* ==========================================================================
     SUBSCRIPTION BILLING, GATEWAY VERIFICATION & LIFECYCLE
     ========================================================================== */
  app.post('/api/subscriptions/checkout', async (req: Request, res: Response) => {
    const activeUser = requireUserSession(req, res);
    if (!activeUser) return;
    try {
      const planId = String(req.body?.plan_id ?? '') as PlanId;
      const gateway = String(req.body?.gateway ?? 'paystack') as PaymentGateway;
      const billingCycle = (req.body?.billing_cycle === 'annual' ? 'annual' : 'monthly') as 'monthly' | 'annual';

      if (planId === 'free' || gateway === 'free') {
        const result = workspaceStore.downgradeToFree();
        res.json({ status: 'downgraded', ...result });
        return;
      }

      if (gateway !== 'paystack' && gateway !== 'flutterwave') {
        res.status(400).json({ error: 'Unsupported payment gateway.' });
        return;
      }

      const pending = workspaceStore.createPendingCheckout({
        user_id: activeUser.user_id,
        email: activeUser.email,
        plan_id: planId,
        gateway,
        billing_cycle: billingCycle,
      });

      const appOrigin = resolveAppOrigin(req);
      const requiredEnv = gateway === 'paystack' ? 'PAYSTACK_SECRET_KEY' : 'FLUTTERWAVE_SECRET_KEY';
      if (!process.env[requiredEnv]?.trim()) {
        res.status(428).json({
          code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
          error: `${gateway === 'paystack' ? 'Paystack' : 'Flutterwave'} secret key (${requiredEnv}) is not configured in server secrets. Sky Vault never grants paid entitlements without backend payment verification.`,
          required_env_var: requiredEnv,
          webhook_url: `${appOrigin}/api/webhooks/${gateway}`,
          pending_reference: pending.reference,
        });
        return;
      }

      const session = await initializeGatewayCheckout({
        gateway,
        email: activeUser.email,
        amount_ngn: pending.amount_ngn,
        reference: pending.reference,
        callback_url: `${appOrigin}/?payment_verify=${encodeURIComponent(pending.reference)}&gateway=${gateway}`,
        metadata: {
          user_id: activeUser.user_id,
          plan_id: planId,
          billing_cycle: billingCycle,
        },
      });

      res.json({
        status: 'checkout_initialized',
        authorization_url: session.authorization_url,
        reference: session.reference,
        access_code: session.access_code,
      });
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Checkout initialization failed' });
    }
  });

  app.post('/api/subscriptions/verify', async (req: Request, res: Response) => {
    const activeUser = requireUserSession(req, res);
    if (!activeUser) return;
    try {
      const reference = typeof req.body?.reference === 'string' ? req.body.reference.trim() : '';
      const transactionId = typeof req.body?.transaction_id === 'string' ? req.body.transaction_id.trim() : undefined;
      if (!reference) {
        res.status(400).json({ error: 'Payment reference is required for backend verification.' });
        return;
      }

      const alreadyVerified = workspaceStore.getSubscriptionByReference(reference);
      if (alreadyVerified) {
        const ws = workspaceStore.getWorkspace(activeUser.user_id);
        res.json({
          verified: true,
          already_processed: true,
          profile: ws.profile,
          subscription: alreadyVerified,
          entitlements: ws.entitlements,
        });
        return;
      }

      const pending = workspaceStore.getPendingCheckout(reference);
      if (pending) {
        if (pending.user_id !== activeUser.user_id) {
          res.status(403).json({ error: 'This payment reference belongs to a different Sky Vault account.' });
          return;
        }
        if (pending.status === 'failed' || pending.status === 'abandoned') {
          res.status(402).json({
            error: pending.failure_reason || `Payment status is "${pending.status}". Paid plan was not activated.`,
          });
          return;
        }

        const requiredEnv = pending.gateway === 'paystack' ? 'PAYSTACK_SECRET_KEY' : 'FLUTTERWAVE_SECRET_KEY';
        if (!process.env[requiredEnv]?.trim()) {
          res.status(428).json({
            code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
            error: `${requiredEnv} must be configured on the server before payment verification can run.`,
          });
          return;
        }

        const check = await verifyGatewayTransaction({
          gateway: pending.gateway,
          reference: pending.reference,
          transaction_id: transactionId,
          expected_amount_ngn: pending.amount_ngn,
          expected_user_id: pending.user_id,
          expected_email: pending.email,
        });

        if (!check.verified) {
          const failureStatus = check.gateway_status === 'abandoned' ? 'abandoned' : 'failed';
          workspaceStore.markCheckoutFailed(
            pending.reference,
            check.failure_reason || `Gateway status "${check.gateway_status}"`,
            failureStatus,
          );
          res.status(402).json({
            error:
              check.failure_reason ||
              `Gateway reported status "${check.gateway_status}" (verified NGN ${check.paid_amount_ngn}). Paid plan was not activated.`,
          });
          return;
        }

        const activated = workspaceStore.activateVerifiedSubscription({
          plan_id: pending.plan_id,
          gateway: pending.gateway,
          billing_cycle: pending.billing_cycle,
          gateway_reference: pending.reference,
          amount_ngn: check.paid_amount_ngn,
          verification_note: `Backend verified via ${pending.gateway} (${check.currency} ${check.paid_amount_ngn})`,
          intended_user_id: pending.user_id,
          actor: 'user',
        });

        res.json({ verified: true, ...activated });
        return;
      }

      if (!process.env.PAYSTACK_SECRET_KEY?.trim()) {
        res.status(404).json({ error: 'No pending checkout found for that reference.' });
        return;
      }

      const fallbackCheck = await verifyGatewayTransaction({
        gateway: 'paystack',
        reference,
        expected_amount_ngn: 1,
        expected_user_id: activeUser.user_id,
        expected_email: activeUser.email,
      });

      if (!fallbackCheck.verified) {
        res.status(fallbackCheck.gateway_status === 'not_found' ? 404 : 402).json({
          error: fallbackCheck.failure_reason || 'Invalid or unverified transaction reference.',
        });
        return;
      }

      const metaPlanId =
        fallbackCheck.metadata && typeof fallbackCheck.metadata.plan_id === 'string'
          ? (fallbackCheck.metadata.plan_id as PlanId)
          : undefined;
      const metaCycle =
        fallbackCheck.metadata?.billing_cycle === 'annual' ? ('annual' as const) : ('monthly' as const);
      const plan = workspaceStore.getPlans().find((p) => p.id === metaPlanId);
      if (!plan) {
        res.status(400).json({ error: 'Verified transaction metadata is missing a valid Sky Vault plan.' });
        return;
      }
      const expectedNgn = metaCycle === 'annual' ? plan.price_ngn_annual : plan.price_ngn_monthly;
      if (expectedNgn <= 0 || fallbackCheck.paid_amount_kobo < Math.round(expectedNgn * 100)) {
        res.status(402).json({
          error: `Paid amount (${fallbackCheck.paid_amount_ngn} NGN) is below the required plan price (${expectedNgn} NGN).`,
        });
        return;
      }

      const activated = workspaceStore.activateVerifiedSubscription({
        plan_id: plan.id,
        gateway: 'paystack',
        billing_cycle: metaCycle,
        gateway_reference: reference,
        amount_ngn: fallbackCheck.paid_amount_ngn,
        verification_note: `Backend verified via Paystack (${fallbackCheck.currency} ${fallbackCheck.paid_amount_ngn})`,
        intended_user_id: activeUser.user_id,
        actor: 'user',
      });

      res.json({ verified: true, ...activated });
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Payment verification failed' });
    }
  });

  app.post('/api/subscriptions/downgrade', (req: Request, res: Response) => {
    const activeUser = requireUserSession(req, res);
    if (!activeUser) return;
    const out = workspaceStore.downgradeToFree();
    res.json(out);
  });

  app.post('/api/subscriptions/lifecycle', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const isAdmin = workspaceStore.verifyAdminSession(token);
    if (!isAdmin) {
      const user = requireUserSession(req, res);
      if (!user) return;
    }
    try {
      const action = req.body?.action as
        | 'enter_grace_period'
        | 'expire_subscription'
        | 'cancel_subscription'
        | 'refund_latest'
        | 'restore_active';
      const allowed = [
        'enter_grace_period',
        'expire_subscription',
        'cancel_subscription',
        'refund_latest',
        'restore_active',
      ];
      if (!allowed.includes(action)) {
        res.status(400).json({ error: 'Invalid lifecycle action.' });
        return;
      }
      const entitlements = workspaceStore.applySubscriptionLifecycle(action, { isAdmin });
      res.json({ entitlements });
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Lifecycle update failed' });
    }
  });

  app.post('/api/webhooks/paystack', async (req: Request, res: Response) => {
    try {
      if (!process.env.PAYSTACK_SECRET_KEY?.trim()) {
        res.status(503).json({ error: 'Paystack webhook secret is not configured on the server.' });
        return;
      }

      const rawBody = (req as Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
      const signature = String(req.headers['x-paystack-signature'] ?? '');
      if (!verifyPaystackWebhookSignature(rawBody, signature)) {
        console.warn('[Paystack Webhook] Rejected request with invalid HMAC-SHA512 signature');
        res.status(401).json({ error: 'Invalid Paystack webhook signature' });
        return;
      }

      const event = String(req.body?.event ?? '');
      const data = (req.body?.data ?? {}) as Record<string, unknown>;
      const reference = String(data.reference ?? data.transaction_reference ?? '');
      const eventKey = `paystack:${event}:${String(data.id ?? reference ?? 'none')}`;

      if (!workspaceStore.claimWebhookEventKey(eventKey)) {
        res.json({ received: true, duplicate: true });
        return;
      }

      if (event === 'charge.success' && reference) {
        const currency = String(data.currency ?? '').toUpperCase();
        const paidKobo = Math.round(Number(data.amount ?? 0));
        const paidNgn = Math.round(paidKobo / 100);
        const metadata = (data.metadata ?? {}) as Record<string, unknown>;
        const pending = workspaceStore.getPendingCheckout(reference);

        const planId = pending?.plan_id ?? (typeof metadata.plan_id === 'string' ? (metadata.plan_id as PlanId) : undefined);
        const billingCycle = pending?.billing_cycle ?? (metadata.billing_cycle === 'annual' ? 'annual' : 'monthly');
        const intendedUserId = pending?.user_id ?? (typeof metadata.user_id === 'string' ? metadata.user_id : undefined);
        const plan = workspaceStore.getPlans().find((p) => p.id === planId);

        if (!plan) {
          console.warn(`[Paystack Webhook] Ignored charge.success for unknown plan (ref=${reference})`);
          res.status(400).json({ error: 'Transaction plan could not be resolved.' });
          return;
        }

        const expectedNgn =
          pending?.amount_ngn ?? (billingCycle === 'annual' ? plan.price_ngn_annual : plan.price_ngn_monthly);
        if (currency !== 'NGN' || expectedNgn <= 0 || paidKobo < Math.round(expectedNgn * 100)) {
          const reason = `Webhook amount/currency mismatch for ref=${reference}: got ${paidNgn} ${currency}, expected ${expectedNgn} NGN`;
          console.warn(`[Paystack Webhook] ${reason}`);
          workspaceStore.markCheckoutFailed(reference, reason, 'failed');
          res.status(400).json({ error: 'Amount or currency mismatch' });
          return;
        }

        const outcome = workspaceStore.activateVerifiedSubscription({
          plan_id: plan.id,
          gateway: 'paystack',
          billing_cycle: billingCycle,
          gateway_reference: reference,
          amount_ngn: paidNgn,
          verification_note: `Verified via Paystack HMAC webhook (${currency} ${paidNgn})`,
          intended_user_id: intendedUserId,
          actor: 'system',
        });

        res.json({ received: true, duplicate: outcome.already_processed, plan_id: plan.id });
        return;
      }

      if (event === 'charge.failed') {
        const reason = String(data.gateway_response ?? 'Paystack charge failed');
        if (reference) {
          workspaceStore.markCheckoutFailed(reference, reason, 'failed');
        }
        res.json({ received: true, handled: 'charge.failed' });
        return;
      }

      if (event === 'invoice.payment_failed') {
        workspaceStore.applySubscriptionLifecycle('enter_grace_period');
        res.json({ received: true, handled: 'invoice.payment_failed' });
        return;
      }

      if (event === 'refund.processed') {
        workspaceStore.applySubscriptionLifecycle('refund_latest');
        res.json({ received: true, handled: 'refund.processed' });
        return;
      }

      res.json({ received: true, event });
    } catch (err) {
      console.error('[Paystack Webhook] Processing error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Internal webhook processing error' });
    }
  });

  app.post('/api/webhooks/flutterwave', (req: Request, res: Response) => {
    const hash = String(req.headers['verif-hash'] ?? '');
    if (!verifyFlutterwaveWebhookSignature(hash)) {
      res.status(401).json({ error: 'Invalid Flutterwave webhook signature' });
      return;
    }
    const status = String(req.body?.data?.status ?? '');
    const txRef = String(req.body?.data?.tx_ref ?? '');
    if (status === 'successful' && txRef) {
      const pending = workspaceStore.getPendingCheckout(txRef);
      if (pending) {
        workspaceStore.activateVerifiedSubscription({
          plan_id: pending.plan_id,
          gateway: 'flutterwave',
          billing_cycle: pending.billing_cycle,
          gateway_reference: txRef,
          amount_ngn: Number(req.body?.data?.amount ?? 0),
          verification_note: 'Verified via Flutterwave webhook',
        });
      }
    }
    res.json({ received: true });
  });

  /* ==========================================================================
     ADMIN AUTHENTICATION & CONFIGURATION DASHBOARD
     ========================================================================== */
  app.get('/api/admin/auth/status', (_req: Request, res: Response) => {
    res.json(workspaceStore.getAdminAuthStatus());
  });

  app.post('/api/admin/setup-password', (req: Request, res: Response) => {
    if (!authRateLimit(`admsetup:${req.ip || 'anon'}`)) {
      res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
      return;
    }
    try {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const result = workspaceStore.setupAdminPassword(password);
      res.status(201).json(result);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to configure admin password',
      });
    }
  });

  app.post('/api/admin/login', (req: Request, res: Response) => {
    if (!authRateLimit(`admlogin:${req.ip || 'anon'}`)) {
      res.status(429).json({ error: 'Too many admin login attempts. Please wait a minute.' });
      return;
    }
    try {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const result = workspaceStore.loginAdmin(password);
      res.json(result);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 401;
      const code = (err as Error & { code?: string }).code;
      res.status(status).json({
        code,
        error: err instanceof Error ? err.message : 'Invalid administrator password',
      });
    }
  });

  app.post('/api/admin/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (token) {
      workspaceStore.logoutAdminSession(token);
    }
    res.json({ signed_out: true });
  });

  app.post('/api/admin/forgot-password', async (req: Request, res: Response) => {
    if (!authRateLimit(`admfp:${req.ip || 'anon'}`)) {
      res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
      return;
    }
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email : '';
      const result = await workspaceStore.requestAdminPasswordReset(email);
      res.json(result);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to process administrator recovery request',
      });
    }
  });

  app.post('/api/admin/reset-password', (req: Request, res: Response) => {
    if (!authRateLimit(`admrp:${req.ip || 'anon'}`)) {
      res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
      return;
    }
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email : '';
      const resetCode = typeof req.body?.reset_code === 'string' ? req.body.reset_code : '';
      const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';
      const result = workspaceStore.confirmAdminPasswordReset({
        email,
        reset_code: resetCode,
        new_password: newPassword,
      });
      res.json(result);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to reset administrator password',
      });
    }
  });

  app.get('/api/admin/session', (req: Request, res: Response) => {
    const token = extractBearerToken(req) ?? '';
    if (!workspaceStore.verifyAdminSession(token)) {
      res.status(401).json({ authenticated: false, error: 'Administrator session required.' });
      return;
    }
    res.json({ authenticated: true });
  });

  app.get('/api/admin/starter-config', (req: Request, res: Response) => {
    const adminToken = extractBearerToken(req);
    if (!adminToken || !workspaceStore.verifyAdminSession(adminToken)) {
      res.status(401).json({ error: 'Administrator Bearer session token is required.' });
      return;
    }
    res.json(workspaceStore.getStarterConfig());
  });

  app.patch('/api/admin/starter-config', (req: Request, res: Response) => {
    try {
      const adminToken = extractBearerToken(req);
      if (!adminToken) {
        res.status(401).json({ error: 'Administrator Bearer session token is required.' });
        return;
      }
      const schema = z.object({
        starter_quota_bytes: z.coerce.number().int().min(1024 * 1024).max(100 * 1024 * 1024 * 1024),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid starter storage quota.' });
        return;
      }
      const config = workspaceStore.updateStarterConfig(
        parsed.data.starter_quota_bytes,
        adminToken,
      );
      res.json(config);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Unable to update starter config' });
    }
  });

  app.patch('/api/admin/plans/:planId', (req: Request, res: Response) => {
    try {
      const adminToken = extractBearerToken(req);
      if (!adminToken) {
        res.status(401).json({ error: 'Administrator Bearer session token is required.' });
        return;
      }
      const patchSchema = z.object({
        name: z.string().trim().min(1).max(80).optional(),
        audience_label: z.string().trim().min(1).max(200).optional(),
        max_cloud_accounts: z.coerce.number().int().min(1).max(500).optional(),
        vault_quota_bytes: z.coerce.number().int().min(0).optional(),
        price_ngn_monthly: z.coerce.number().int().min(0).optional(),
        price_ngn_annual: z.coerce.number().int().min(0).optional(),
        grace_period_days: z.coerce.number().int().min(0).max(365).optional(),
        retention_days: z.coerce.number().int().min(0).max(365).optional(),
        version_history_days: z.coerce.number().int().min(0).max(365).optional(),
        duplicate_copy_protection: z.boolean().optional(),
        lossless_dedup_tools: z.boolean().optional(),
        enhanced_recovery: z.boolean().optional(),
        billing_intervals: z.array(z.enum(['monthly', 'annual'])).min(1).optional(),
      });
      const parsed = patchSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid plan configuration.' });
        return;
      }
      const plan = workspaceStore.updatePlanConfig(
        String(req.params.planId),
        parsed.data,
        adminToken,
      );
      res.json({ plan });
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Unable to update plan config' });
    }
  });

  app.post('/api/admin/plans', (req: Request, res: Response) => {
    try {
      const adminToken = extractBearerToken(req);
      if (!adminToken) {
        res.status(401).json({ error: 'Administrator Bearer session token is required.' });
        return;
      }
      const createPlanSchema = z.object({
        id: z.string().trim().min(1).max(40),
        name: z.string().trim().min(1).max(80),
        tier_code: z.enum(['stone', 'gold', 'diamond']).default('gold'),
        audience_label: z.string().trim().max(200).optional().default('Custom configured storage tier'),
        max_cloud_accounts: z.coerce.number().int().min(1).max(500).default(10),
        vault_quota_bytes: z.coerce.number().int().min(0).default(0),
        price_ngn_monthly: z.coerce.number().int().min(0).default(0),
        price_ngn_annual: z.coerce.number().int().min(0).default(0),
        grace_period_days: z.coerce.number().int().min(0).max(365).default(14),
        retention_days: z.coerce.number().int().min(0).max(365).default(30),
      });
      const parsed = createPlanSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid custom plan payload.' });
        return;
      }
      const plan = workspaceStore.createCustomPlan(parsed.data, adminToken);
      res.status(201).json({ plan });
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Unable to create custom plan' });
    }
  });

  /* ==========================================================================
     FILES, BACKUPS, RECOVERY & SVI ASSISTANT (BEARER REQUIRED)
     ========================================================================== */
  app.post('/api/files/upload', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    if (!uploadRateLimit(`fup:${profile.user_id}`)) {
      res.status(429).json({ error: 'Upload rate limit exceeded.' });
      return;
    }
    try {
      const { name, drawer_slug, provider, cloud_account_id, mime_type, content_base64, size_bytes } =
        req.body ?? {};
      if (!name || typeof name !== 'string') {
        res.status(400).json({ error: 'Valid file name is required' });
        return;
      }
      const result = workspaceStore.uploadFile({
        name,
        drawer_slug: (drawer_slug ?? 'other') as DrawerSlug,
        provider: (provider ?? 'sky_vault') as FileLocationProvider,
        cloud_account_id: typeof cloud_account_id === 'string' ? cloud_account_id : null,
        mime_type: String(mime_type ?? 'application/octet-stream'),
        content_base64: typeof content_base64 === 'string' ? content_base64 : undefined,
        size_bytes: typeof size_bytes === 'number' ? size_bytes : undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Upload failed' });
    }
  });

  app.patch('/api/files/:id', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const id = String(req.params.id);
      const { action, name, drawer_slug, remote_path, confirm_only_copy } = req.body ?? {};
      if (action === 'rename') {
        const file = workspaceStore.renameFile(id, String(name ?? ''));
        res.json({ file });
        return;
      }
      if (action === 'move') {
        const file = workspaceStore.moveFile(
          id,
          String(drawer_slug ?? 'other') as DrawerSlug,
          typeof remote_path === 'string' ? remote_path : undefined,
        );
        res.json({ file });
        return;
      }
      if (action === 'trash' || action === 'restore') {
        const file = workspaceStore.trashOrRestoreFile(
          id,
          action === 'trash',
          Boolean(confirm_only_copy),
        );
        res.json({ file });
        return;
      }
      res.status(400).json({ error: 'Unknown file action' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'File update failed' });
    }
  });

  app.delete('/api/files/:id', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const confirmOnlyCopy = req.query.confirm_only_copy === 'true';
      const result = workspaceStore.permanentlyDeleteFile(String(req.params.id), confirmOnlyCopy);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  });

  app.post('/api/backups/retry/:id', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const run = workspaceStore.retryFailedBackup(String(req.params.id));
      res.json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Backup retry failed' });
    }
  });

  app.post('/api/backups/exclusions', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const exclusion = workspaceStore.addBackupExclusion(
        String(req.body?.folder_path ?? ''),
        String(req.body?.reason ?? ''),
      );
      res.status(201).json({ exclusion });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to add exclusion' });
    }
  });

  app.delete('/api/backups/exclusions/:id', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      workspaceStore.removeBackupExclusion(String(req.params.id));
      res.json({ deleted: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to remove exclusion' });
    }
  });

  app.post('/api/recovery/jobs', (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const { target_type, target_provider, file_ids } = req.body ?? {};
      if (!Array.isArray(file_ids) || file_ids.length === 0) {
        res.status(400).json({ error: 'file_ids array is required' });
        return;
      }
      const result = workspaceStore.createRecoveryJob({
        target_type: target_type ?? 'integrity_check',
        target_provider: target_provider ?? null,
        file_ids: file_ids.map(String),
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Recovery job failed' });
    }
  });

  app.post('/api/svi/chat', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    if (!checkSviRateLimit(profile.user_id)) {
      res.status(429).json({ error: 'Rate limit exceeded (20 requests/min). Please wait a moment.' });
      return;
    }
    const message = req.body?.message;
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    if (!message || typeof message !== 'string' || message.trim().length === 0 || message.length > 2000) {
      res.status(400).json({ error: 'Provide a non-empty message under 2000 characters.' });
      return;
    }
    try {
      const reply = await runSviChat({
        userId: profile.user_id,
        message: message.trim(),
        history,
      });
      res.json(reply);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 502;
      const msg = err instanceof Error ? err.message : 'SVI service unavailable';
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/svi/confirm', async (req: Request, res: Response) => {
    const profile = requireUserSession(req, res);
    if (!profile) return;
    try {
      const { action_id, decision } = req.body ?? {};
      if (!action_id || typeof action_id !== 'string') {
        res.status(400).json({ error: 'action_id is required' });
        return;
      }
      if (decision === 'cancel') {
        workspaceStore.cancelSviAction(action_id);
        res.json({ cancelled: true });
        return;
      }
      const outcome = await workspaceStore.confirmSviAction(action_id);
      res.json({ confirmed: true, ...outcome });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Confirmation failed' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  // Global sanitized error handler (must remain 4-arg middleware after routes)
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = (req as Request & { requestId?: string }).requestId || 'unknown';
    const status = (err as Error & { statusCode?: number })?.statusCode ?? 500;
    const message =
      status >= 500
        ? 'An internal server error occurred.'
        : err instanceof Error
          ? err.message
          : 'Request failed.';
    if (status >= 500) {
      console.error(
        `[HTTP_ERR] ${JSON.stringify({
          requestId,
          method: req.method,
          path: req.originalUrl.split('?')[0],
          status,
          error: err instanceof Error ? err.message : String(err),
        })}`,
      );
    }
    if (!res.headersSent) {
      res.status(status).json({ error: message, requestId });
    }
  });

  const syncScheduler = startPooledSyncScheduler();
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Sky Vault server listening on http://0.0.0.0:${port}`);
  });

  const shutdown = () => {
    syncScheduler.stop();
    server.close(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start Sky Vault server:', err);
  process.exit(1);
});

void Readable;
