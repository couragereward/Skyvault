-- Destructive cleanup of removed provider rows, schema support for 5 pre-provisioned slots,
-- optional managed Starter bucket, and Admin runtime configuration.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'files'
  ) THEN
    DELETE FROM public.files
    WHERE provider NOT IN (
      'cloudflare_r2',
      'backblaze_b2',
      'storj',
      'tigris',
      'mega',
      'webdav',
      'sftp',
      'sky_vault',
      'skyvault_paid',
      'starter'
    );

    ALTER TABLE public.files DROP CONSTRAINT IF EXISTS files_provider_check;
    ALTER TABLE public.files
      ADD CONSTRAINT files_provider_check
      CHECK (
        provider IN (
          'cloudflare_r2',
          'backblaze_b2',
          'storj',
          'tigris',
          'mega',
          'webdav',
          'sftp',
          'sky_vault',
          'skyvault_paid',
          'starter'
        )
      );
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'cloud_accounts'
  ) THEN
    DELETE FROM public.cloud_accounts
    WHERE provider NOT IN (
      'cloudflare_r2',
      'backblaze_b2',
      'storj',
      'tigris',
      'mega',
      'webdav',
      'sftp'
    );

    ALTER TABLE public.cloud_accounts DROP CONSTRAINT IF EXISTS cloud_accounts_provider_check;
    ALTER TABLE public.cloud_accounts
      ADD CONSTRAINT cloud_accounts_provider_check
      CHECK (
        provider IN (
          'cloudflare_r2',
          'backblaze_b2',
          'storj',
          'tigris',
          'mega',
          'webdav',
          'sftp'
        )
      );
  END IF;
END $$;

ALTER TABLE public.pooled_linked_accounts
  DROP CONSTRAINT IF EXISTS pooled_linked_accounts_provider_check,
  DROP CONSTRAINT IF EXISTS pooled_linked_accounts_status_check;

ALTER TABLE public.pooled_linked_accounts
  ALTER COLUMN encrypted_creds DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS is_default_slot BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS suggested_quota_bytes BIGINT NULL,
  ADD COLUMN IF NOT EXISTS suggested_quota_hint TEXT NULL,
  ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ NULL;

ALTER TABLE public.pooled_linked_accounts
  ADD CONSTRAINT pooled_linked_accounts_provider_check
  CHECK (provider IN ('starter', 's3', 'mega', 'skyvault_paid', 'webdav', 'sftp'));

ALTER TABLE public.pooled_linked_accounts
  ADD CONSTRAINT pooled_linked_accounts_status_check
  CHECK (status IN ('awaiting_credentials', 'active', 'full', 'error', 'disabled'));

CREATE TABLE IF NOT EXISTS public.admin_runtime_config (
  id TEXT PRIMARY KEY DEFAULT 'default',
  starter_quota_bytes BIGINT NOT NULL DEFAULT 1073741824 CHECK (starter_quota_bytes >= 1048576),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_runtime_config ENABLE ROW LEVEL SECURITY;

INSERT INTO public.admin_runtime_config (id, starter_quota_bytes)
VALUES ('default', 1073741824)
ON CONFLICT (id) DO NOTHING;
