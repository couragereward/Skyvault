import crypto from 'node:crypto';
import type { GatewayAvailability, PaymentGateway } from '../src/types/skyvault.ts';

const PAYSTACK_TIMEOUT_MS = 12_000;

export function getPaystackKeyMode(): 'test' | 'live' | 'unconfigured' {
  const key = process.env.PAYSTACK_SECRET_KEY?.trim() ?? '';
  if (!key) return 'unconfigured';
  if (key.startsWith('sk_live_')) return 'live';
  return 'test';
}

export function getGatewayAvailability(appUrl: string): GatewayAvailability {
  return {
    paystack_configured: Boolean(process.env.PAYSTACK_SECRET_KEY?.trim()),
    paystack_mode: getPaystackKeyMode(),
    flutterwave_configured: Boolean(process.env.FLUTTERWAVE_SECRET_KEY?.trim()),
    public_app_url: appUrl,
  };
}

export async function initializeGatewayCheckout(params: {
  gateway: Exclude<PaymentGateway, 'free'>;
  email: string;
  amount_ngn: number;
  reference: string;
  callback_url: string;
  metadata: Record<string, unknown>;
}): Promise<{ authorization_url: string; reference: string; access_code?: string }> {
  if (params.gateway === 'paystack') {
    const key = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!key) {
      throw new Error('PAYSTACK_SECRET_KEY is not configured in server secrets.');
    }
    if (!Number.isFinite(params.amount_ngn) || params.amount_ngn <= 0) {
      throw new Error('Payment amount must be greater than zero.');
    }
    const amountKobo = Math.round(params.amount_ngn * 100);
    const res = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: params.email,
        amount: amountKobo, // Naira -> Kobo
        currency: 'NGN',
        reference: params.reference,
        callback_url: params.callback_url,
        metadata: {
          ...params.metadata,
          cancel_action: params.callback_url,
        },
      }),
      signal: AbortSignal.timeout(PAYSTACK_TIMEOUT_MS),
    });
    const json = (await res.json()) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; access_code?: string; reference?: string };
    };
    if (!res.ok || !json.status || !json.data?.authorization_url) {
      throw new Error(json.message || 'Unable to initialize Paystack checkout');
    }
    return {
      authorization_url: json.data.authorization_url,
      access_code: json.data.access_code,
      reference: json.data.reference ?? params.reference,
    };
  }

  const flwKey = process.env.FLUTTERWAVE_SECRET_KEY?.trim();
  if (!flwKey) {
    throw new Error('FLUTTERWAVE_SECRET_KEY is not configured in server secrets.');
  }
  const res = await fetch('https://api.flutterwave.com/v3/payments', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${flwKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      tx_ref: params.reference,
      amount: params.amount_ngn,
      currency: 'NGN',
      redirect_url: params.callback_url,
      customer: { email: params.email },
      meta: params.metadata,
    }),
    signal: AbortSignal.timeout(PAYSTACK_TIMEOUT_MS),
  });
  const json = (await res.json()) as {
    status?: string;
    message?: string;
    data?: { link?: string };
  };
  if (!res.ok || json.status !== 'success' || !json.data?.link) {
    throw new Error(json.message || 'Unable to initialize Flutterwave checkout');
  }
  return {
    authorization_url: json.data.link,
    reference: params.reference,
  };
}

export interface VerifiedTransactionResult {
  verified: boolean;
  gateway_status: string;
  paid_amount_ngn: number;
  paid_amount_kobo: number;
  currency: string;
  reference: string;
  customer_email?: string;
  metadata?: Record<string, unknown>;
  failure_reason?: string;
}

export async function verifyGatewayTransaction(params: {
  gateway: Exclude<PaymentGateway, 'free'>;
  reference: string;
  transaction_id?: string;
  expected_amount_ngn: number;
  expected_user_id?: string;
  expected_email?: string;
}): Promise<VerifiedTransactionResult> {
  if (params.gateway === 'paystack') {
    const key = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!key) {
      throw new Error('PAYSTACK_SECRET_KEY is not configured.');
    }
    const res = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(params.reference)}`,
      {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(PAYSTACK_TIMEOUT_MS),
      },
    );
    const json = (await res.json()) as {
      status?: boolean;
      message?: string;
      data?: {
        status?: string;
        reference?: string;
        amount?: number;
        currency?: string;
        gateway_response?: string;
        customer?: { email?: string };
        metadata?: Record<string, unknown>;
      };
    };

    if (!res.ok || !json.status || !json.data) {
      return {
        verified: false,
        gateway_status: json.data?.status ?? (res.status === 404 ? 'not_found' : 'api_error'),
        paid_amount_ngn: 0,
        paid_amount_kobo: 0,
        currency: 'NGN',
        reference: params.reference,
        failure_reason: json.message || `Paystack verification returned HTTP ${res.status}.`,
      };
    }

    const paidKobo = Math.round(Number(json.data.amount ?? 0));
    const paidNgn = Math.round(paidKobo / 100);
    const expectedKobo = Math.round(params.expected_amount_ngn * 100);
    const currency = String(json.data.currency ?? '').toUpperCase();
    const returnedRef = String(json.data.reference ?? '');
    const gatewayStatus = String(json.data.status ?? 'unknown').toLowerCase();
    const customerEmail = json.data.customer?.email?.trim().toLowerCase();
    const metaUserId =
      json.data.metadata && typeof json.data.metadata.user_id === 'string'
        ? json.data.metadata.user_id
        : undefined;

    let failureReason: string | undefined;
    if (gatewayStatus !== 'success') {
      failureReason = `Transaction status is "${gatewayStatus}"${
        json.data.gateway_response ? ` (${json.data.gateway_response})` : ''
      }.`;
    } else if (returnedRef !== params.reference) {
      failureReason = 'Transaction reference returned by Paystack does not match the requested reference.';
    } else if (currency !== 'NGN') {
      failureReason = `Expected currency NGN but received "${currency || 'unknown'}".`;
    } else if (expectedKobo <= 0 || paidKobo < expectedKobo) {
      failureReason = `Paid amount (${paidNgn} NGN) is less than expected (${params.expected_amount_ngn} NGN).`;
    } else if (params.expected_user_id && metaUserId && metaUserId !== params.expected_user_id) {
      failureReason = 'Transaction intended user does not match the current Sky Vault account.';
    } else if (params.expected_email && customerEmail && customerEmail !== params.expected_email.toLowerCase()) {
      failureReason = 'Customer email on Paystack transaction does not match account email.';
    }

    return {
      verified: !failureReason,
      gateway_status: gatewayStatus,
      paid_amount_ngn: paidNgn,
      paid_amount_kobo: paidKobo,
      currency: currency || 'NGN',
      reference: returnedRef || params.reference,
      customer_email: customerEmail,
      metadata: json.data.metadata,
      failure_reason: failureReason,
    };
  }

  const flwKey = process.env.FLUTTERWAVE_SECRET_KEY?.trim();
  if (!flwKey) {
    throw new Error('FLUTTERWAVE_SECRET_KEY is not configured.');
  }
  const targetId = params.transaction_id || params.reference;
  const res = await fetch(
    `https://api.flutterwave.com/v3/transactions/${encodeURIComponent(targetId)}/verify`,
    {
      headers: { Authorization: `Bearer ${flwKey}` },
      signal: AbortSignal.timeout(PAYSTACK_TIMEOUT_MS),
    },
  );
  const json = (await res.json()) as {
    status?: string;
    message?: string;
    data?: { status?: string; amount?: number; currency?: string; tx_ref?: string };
  };
  const paidNgn = Number(json.data?.amount ?? 0);
  const currency = String(json.data?.currency ?? '').toUpperCase();
  const gatewayStatus = String(json.data?.status ?? 'unknown').toLowerCase();
  const ok =
    res.ok &&
    json.status === 'success' &&
    gatewayStatus === 'successful' &&
    currency === 'NGN' &&
    params.expected_amount_ngn > 0 &&
    paidNgn >= params.expected_amount_ngn;

  return {
    verified: ok,
    gateway_status: gatewayStatus,
    paid_amount_ngn: paidNgn,
    paid_amount_kobo: Math.round(paidNgn * 100),
    currency: currency || 'NGN',
    reference: json.data?.tx_ref ?? params.reference,
    failure_reason: ok ? undefined : json.message || `Flutterwave status "${gatewayStatus}" did not satisfy verification.`,
  };
}

export function verifyPaystackWebhookSignature(rawBody: string, signatureHeader: string): boolean {
  const key = process.env.PAYSTACK_SECRET_KEY?.trim();
  const cleanSig = signatureHeader.trim().toLowerCase();
  if (!key || !cleanSig) return false;
  const computed = crypto.createHmac('sha512', key).update(rawBody, 'utf8').digest('hex').toLowerCase();
  const bufA = Buffer.from(computed, 'utf8');
  const bufB = Buffer.from(cleanSig, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyFlutterwaveWebhookSignature(verifHashHeader: string): boolean {
  const expected = process.env.FLUTTERWAVE_WEBHOOK_HASH?.trim();
  if (!expected || !verifHashHeader) return false;
  const bufA = Buffer.from(expected, 'utf8');
  const bufB = Buffer.from(verifHashHeader, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
