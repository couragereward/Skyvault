-- Sky Vault Universal Cloud Storage Discovery, Multi-Account Limits & Native Storage Schema
-- Extends 202612020001_sky_vault_schema.sql

-- 1. Update plans table for configurable entitlements (Free=5, Premium=15, Premium Plus=30), grace periods & retention
alter table public.plans
  add column if not exists grace_period_days integer not null default 0,
  add column if not exists retention_days integer not null default 0,
  add column if not exists billing_intervals text[] not null default array['monthly', 'annual'];

update public.plans set max_cloud_accounts = 5, grace_period_days = 0, retention_days = 0 where id = 'free';
update public.plans set max_cloud_accounts = 15, grace_period_days = 14, retention_days = 30 where id = 'premium';
update public.plans set max_cloud_accounts = 30, grace_period_days = 30, retention_days = 90 where id = 'premium_plus';

-- 2. Expand profiles role and default system theme (Emerald Aura)
alter table public.profiles
  add column if not exists role text not null default 'user' check (role in ('user', 'admin'));

alter table public.profiles
  alter column theme_preference set default 'system';

-- 3. Expand cloud_accounts for all universal providers, multiple accounts per provider, capability snapshots & encrypted keys
alter table public.cloud_accounts
  drop constraint if exists cloud_accounts_provider_check;

alter table public.cloud_accounts
  add constraint cloud_accounts_provider_check check (
    provider in (
      'google_drive', 'onedrive', 'dropbox', 'icloud_drive', 'mega',
      'box', 'pcloud', 'amazon_s3', 'backblaze_b2', 'nextcloud'
    )
  );

alter table public.cloud_accounts
  add column if not exists external_account_id text,
  add column if not exists connection_source text not null default 'live_oauth',
  add column if not exists granted_scopes text[] not null default '{}',
  add column if not exists encrypted_credentials bytea;

create unique index if not exists idx_cloud_accounts_no_duplicate
  on public.cloud_accounts(user_id, provider, external_account_id)
  where external_account_id is not null;

-- Refresh safe view (never exposing encrypted token/credential columns)
create or replace view public.cloud_accounts_safe as
select
  id, user_id, provider, account_label, account_email, external_account_id,
  connection_source, quota_total_bytes, quota_used_bytes, status, health_note,
  last_sync_at, granted_scopes, token_expires_at, created_at, updated_at
from public.cloud_accounts;

-- 4. Native Sky Vault Storage folders & files (separate from external cloud accounts)
create table if not exists public.native_vault_folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  path text not null,
  name text not null,
  parent_path text not null default '/',
  created_at timestamptz not null default now(),
  unique (user_id, path)
);

alter table public.native_vault_folders enable row level security;

create policy "Users manage own native folders"
  on public.native_vault_folders for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create table if not exists public.native_vault_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  folder_path text not null default '/',
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  sha256_checksum text not null,
  storage_key text not null,
  backup_status text not null default 'verified',
  sync_status text not null default 'synced',
  version_number integer not null default 1,
  created_at timestamptz not null default now(),
  modified_at timestamptz not null default now()
);

alter table public.native_vault_files enable row level security;

create policy "Users manage own native files"
  on public.native_vault_files for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
