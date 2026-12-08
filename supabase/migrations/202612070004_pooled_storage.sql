-- Pooled Storage Accounts, Combined File Index & Per-User Replication Settings
-- Direct credential-based pooled storage extensions for SkyVault (Additive & Idempotent)

CREATE TABLE IF NOT EXISTS public.pooled_linked_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('s3', 'mega', 'skyvault_paid', 'webdav', 'sftp')),
  preset TEXT NULL,
  label TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 1,
  quota_bytes BIGINT NOT NULL DEFAULT 0 CHECK (quota_bytes >= 0),
  used_bytes BIGINT NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
  reserved_bytes BIGINT NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
  disabled BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'active',
  status_message TEXT NULL,
  encrypted_creds JSONB NOT NULL,
  credential_hints JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_synced_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.pooled_linked_accounts
  ADD COLUMN IF NOT EXISTS reserved_bytes BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS disabled BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.pooled_linked_accounts
  DROP CONSTRAINT IF EXISTS pooled_linked_accounts_status_check;

ALTER TABLE public.pooled_linked_accounts
  ADD CONSTRAINT pooled_linked_accounts_status_check
  CHECK (status IN ('active', 'full', 'error', 'unavailable', 'disabled'));

CREATE INDEX IF NOT EXISTS idx_pooled_linked_accounts_user_priority
  ON public.pooled_linked_accounts (user_id, priority, created_at);

CREATE TABLE IF NOT EXISTS public.pooled_files (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  size BIGINT NOT NULL CHECK (size >= 0),
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  drawer_slug TEXT NOT NULL DEFAULT 'other',
  account_id TEXT NOT NULL,
  remote_key TEXT NOT NULL,
  replica_account_id TEXT NULL,
  replica_key TEXT NULL,
  is_chunked BOOLEAN NOT NULL DEFAULT false,
  chunks JSONB NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unavailable', 'uploading')),
  checksum_sha256 TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.pooled_files
  ADD COLUMN IF NOT EXISTS drawer_slug TEXT NOT NULL DEFAULT 'other',
  ADD COLUMN IF NOT EXISTS is_chunked BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS chunks JSONB NULL;

CREATE INDEX IF NOT EXISTS idx_pooled_files_user_created
  ON public.pooled_files (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pooled_files_account
  ON public.pooled_files (account_id);

CREATE TABLE IF NOT EXISTS public.pooled_user_settings (
  user_id TEXT PRIMARY KEY,
  replication_enabled BOOLEAN NOT NULL DEFAULT false,
  skyvault_overflow_enabled BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.pooled_upload_sessions (
  upload_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  drawer_slug TEXT NOT NULL DEFAULT 'other',
  total_size BIGINT NOT NULL DEFAULT 0 CHECK (total_size >= 0),
  chunk_size INTEGER NOT NULL DEFAULT 8388608,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'completing', 'aborted')),
  parts_received JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pooled_upload_sessions_user
  ON public.pooled_upload_sessions (user_id, expires_at);

ALTER TABLE public.pooled_linked_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pooled_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pooled_user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pooled_upload_sessions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pooled_linked_accounts' AND policyname = 'pooled_accounts_owner_all'
  ) THEN
    CREATE POLICY pooled_accounts_owner_all
      ON public.pooled_linked_accounts
      FOR ALL
      USING (auth.uid()::text = user_id)
      WITH CHECK (auth.uid()::text = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pooled_files' AND policyname = 'pooled_files_owner_all'
  ) THEN
    CREATE POLICY pooled_files_owner_all
      ON public.pooled_files
      FOR ALL
      USING (auth.uid()::text = user_id)
      WITH CHECK (auth.uid()::text = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pooled_user_settings' AND policyname = 'pooled_settings_owner_all'
  ) THEN
    CREATE POLICY pooled_user_settings_owner_all
      ON public.pooled_user_settings
      FOR ALL
      USING (auth.uid()::text = user_id)
      WITH CHECK (auth.uid()::text = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pooled_upload_sessions' AND policyname = 'pooled_upload_sessions_owner_all'
  ) THEN
    CREATE POLICY pooled_upload_sessions_owner_all
      ON public.pooled_upload_sessions
      FOR ALL
      USING (auth.uid()::text = user_id)
      WITH CHECK (auth.uid()::text = user_id);
  END IF;
END $$;
