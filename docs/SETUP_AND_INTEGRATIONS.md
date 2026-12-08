# Sky Vault — Setup, Architecture & Integration Status

## 1. Platform & Scope
- **Platforms**: Web + Android Companion only.
- **Web App**: React 19 + TypeScript + Tailwind CSS v4 + TanStack Query + Motion, backed by Express (`server.ts`) in AI Studio / Node with optional Supabase Postgres persistence.
- **Android Companion**: Native Kotlin app shares the same backend/Supabase project and performs background device backup runs during the `~08:00 AM` and `~08:00 PM` windows. The web app displays, monitors, and manages backup settings and history.
- **Sky Vault Intelligence (SVI)**: Powered by Gemini (`gemini-4-hydrogen`) strictly on the server (`/api/svi/chat` in Express and `supabase/functions/svi-assistant/index.ts` in Supabase).

## 2. Direct Credential-Based Pooled Cloud Storage
Every new account is pre-provisioned with 5 default storage slots (`Cloudflare R2`, `Backblaze B2`, `Storj DCS`, `Tigris Data`, and `MEGA`) in `awaiting_credentials` state, plus support for linking `WebDAV` (Nextcloud, ownCloud, NAS) and `SFTP` servers. Credentials are encrypted per-user with AES-256-GCM (`ENCRYPTION_KEY` / `TOKEN_ENCRYPTION_KEY`, with optional `ENCRYPTION_KEY_VERSION` key rotation):
- **S3-Compatible Presets**: Cloudflare R2, Backblaze B2, Storj DCS, Tigris Data (`@aws-sdk/client-s3` + `@aws-sdk/lib-storage`)
- **MEGA**: Email + password native encrypted protocol (`megajs`)
- **WebDAV**: Nextcloud / ownCloud / NAS App Tokens & WebDAV (`webdav`)
- **SFTP**: Hostname, port, username, password or PEM private key (`ssh2-sftp-client`)
- **Starter Storage Bucket (Optional)**: Feature-flagged via `STARTER_STORAGE_ENABLED=true` and `STARTER_S3_*`, placed at priority `0` ahead of external accounts with admin-configurable quota (default 1 GB).
- **SkyVault Paid S3 Storage**: Feature-flagged via `SKYVAULT_S3_*` and gated to active paid subscribers.

Uploads automatically overflow across linked accounts in user-defined priority order, split cleanly across accounts when needed with SHA-256 verification, and optionally maintain cross-provider replicas.

## 3. Environment & Deployment Steps
1. Copy `.env.example` to `.env` and populate `GEMINI_API_KEY`, `ENCRYPTION_KEY` (32-byte hex or base64), and optionally `PAYSTACK_SECRET_KEY`, `STARTER_STORAGE_ENABLED` + `STARTER_S3_*`, `SKYVAULT_S3_*`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`.
2. Run Supabase migrations (`supabase db push`) when deploying with PostgreSQL.
3. Build & run web app:
   - `npm install`
   - `npm run build`
   - `npm start`
