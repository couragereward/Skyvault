-- Sky Vault Unified Cloud Storage, Lossless Backup & Recovery Schema
-- Shared by Sky Vault Web (Next.js/React) and Android (Kotlin) clients via Supabase.

create extension if not exists pgcrypto;
create extension if not exists pg_cron;

-- 1. PLANS (Server-authoritative plan catalog & tier-to-logo mapping)
create table if not exists public.plans (
  id text primary key,
  tier_code text not null unique check (tier_code in ('stone', 'gold', 'diamond')),
  name text not null,
  audience_label text not null,
  logo_path text not null,
  logo_alt text not null,
  vault_quota_bytes bigint not null default 0,
  max_cloud_accounts integer not null default 2,
  price_ngn_monthly integer not null default 0,
  price_ngn_annual integer not null default 0,
  duplicate_copy_protection boolean not null default false,
  lossless_dedup_tools boolean not null default false,
  version_history_days integer not null default 0,
  enhanced_recovery boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.plans enable row level security;

create policy "Plans are readable by authenticated and anon users"
  on public.plans for select
  using (true);

insert into public.plans (
  id, tier_code, name, audience_label, logo_path, logo_alt,
  vault_quota_bytes, max_cloud_accounts, price_ngn_monthly, price_ngn_annual,
  duplicate_copy_protection, lossless_dedup_tools, version_history_days, enhanced_recovery, sort_order
) values
  (
    'free', 'stone', 'Free', 'For individuals organising connected drives',
    '/brand/logo-stone.png', 'Sky Vault Stone Shield Logo — Free Tier',
    0, 2, 0, 0, false, false, 0, false, 1
  ),
  (
    'premium', 'gold', 'Premium', 'For daily lossless phone & workstation protection',
    '/brand/logo-gold.png', 'Sky Vault Gold Shield Logo — Premium Tier',
    107374182400, 5, 4500, 45000, true, true, 30, true, 2
  ),
  (
    'premium_plus', 'diamond', 'Premium Plus', 'For creators & multi-device archives',
    '/brand/logo-diamond.png', 'Sky Vault Diamond Shield Logo — Premium Plus Tier',
    536870912000, 12, 12500, 125000, true, true, 180, true, 3
  )
on conflict (id) do update set
  tier_code = excluded.tier_code,
  name = excluded.name,
  logo_path = excluded.logo_path,
  logo_alt = excluded.logo_alt,
  vault_quota_bytes = excluded.vault_quota_bytes,
  max_cloud_accounts = excluded.max_cloud_accounts,
  price_ngn_monthly = excluded.price_ngn_monthly,
  price_ngn_annual = excluded.price_ngn_annual,
  duplicate_copy_protection = excluded.duplicate_copy_protection,
  lossless_dedup_tools = excluded.lossless_dedup_tools,
  version_history_days = excluded.version_history_days,
  enhanced_recovery = excluded.enhanced_recovery;

-- 2. PROFILES
create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  plan_id text not null default 'free' references public.plans(id),
  theme_preference text not null default 'light' check (theme_preference in ('light', 'dark', 'system')),
  vault_used_bytes bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "Users can view own profile"
  on public.profiles for select
  using (user_id = auth.uid());

create policy "Users can insert own profile"
  on public.profiles for insert
  with check (user_id = auth.uid());

create policy "Users can update own profile"
  on public.profiles for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 3. SUBSCRIPTIONS (Paystack & Flutterwave NGN billing records)
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_id text not null references public.plans(id),
  gateway text not null check (gateway in ('paystack', 'flutterwave', 'free')),
  gateway_reference text not null,
  amount_ngn integer not null default 0,
  billing_cycle text not null default 'monthly' check (billing_cycle in ('monthly', 'annual')),
  status text not null default 'active' check (status in ('active', 'past_due', 'cancelled', 'pending')),
  paid_at timestamptz not null default now(),
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.subscriptions enable row level security;

create policy "Users can manage own subscriptions"
  on public.subscriptions for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 4. CLOUD ACCOUNTS (OAuth tokens stored encrypted server-side, never returned to browser)
create table if not exists public.cloud_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('google_drive', 'onedrive', 'dropbox', 'mega')),
  account_label text not null,
  account_email text not null,
  quota_total_bytes bigint not null default 0,
  quota_used_bytes bigint not null default 0,
  status text not null default 'connected' check (status in ('connected', 'warning', 'disconnected', 'pending')),
  health_note text not null default 'Healthy',
  last_sync_at timestamptz,
  encrypted_access_token bytea,
  encrypted_refresh_token bytea,
  token_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.cloud_accounts enable row level security;

create policy "Users can manage own cloud accounts"
  on public.cloud_accounts for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- View excluding encrypted token columns for safe client queries
create or replace view public.cloud_accounts_safe as
select
  id, user_id, provider, account_label, account_email,
  quota_total_bytes, quota_used_bytes, status, health_note,
  last_sync_at, created_at, updated_at
from public.cloud_accounts;

-- 5. DRAWERS (Photos, Videos, Music, Documents, Other)
create table if not exists public.drawers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  slug text not null check (slug in ('photos', 'videos', 'music', 'documents', 'other')),
  label text not null,
  sort_order integer not null default 0,
  unique (user_id, slug)
);

alter table public.drawers enable row level security;

create policy "Users can manage own drawers"
  on public.drawers for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 6. FILES (Unified catalog with SHA-256 lossless checksums & real provider/location)
create table if not exists public.files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  drawer_slug text not null check (drawer_slug in ('photos', 'videos', 'music', 'documents', 'other')),
  cloud_account_id uuid references public.cloud_accounts(id) on delete set null,
  provider text not null check (provider in ('google_drive', 'onedrive', 'dropbox', 'sky_vault')),
  remote_path text not null,
  name text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  sha256_checksum text not null,
  backup_status text not null default 'pending' check (backup_status in ('verified', 'waiting_wifi', 'not_backed_up', 'failed')),
  replica_count integer not null default 1 check (replica_count >= 1),
  version_number integer not null default 1,
  is_trashed boolean not null default false,
  trashed_at timestamptz,
  modified_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_files_user_drawer on public.files(user_id, drawer_slug, is_trashed);
create index if not exists idx_files_checksum on public.files(user_id, sha256_checksum);

alter table public.files enable row level security;

create policy "Users can manage own files"
  on public.files for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 7. BACKUP RUNS (Managed & displayed by Web, executed by Android Kotlin worker or server sync)
create table if not exists public.backup_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_name text not null,
  window_label text not null check (window_label in ('08:00 AM Window', '08:00 PM Window', 'Manual Retry')),
  status text not null check (status in ('verified', 'waiting_wifi', 'failed', 'running')),
  files_processed integer not null default 0,
  bytes_transferred bigint not null default 0,
  bytes_saved_dedup bigint not null default 0,
  error_message text,
  started_at timestamptz not null default now(),
  completed_at timestamptz
);

alter table public.backup_runs enable row level security;

create policy "Users can manage own backup runs"
  on public.backup_runs for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 8. BACKUP EXCLUSIONS
create table if not exists public.backup_exclusions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  folder_path text not null,
  reason text not null default 'User excluded',
  created_at timestamptz not null default now()
);

alter table public.backup_exclusions enable row level security;

create policy "Users can manage own backup exclusions"
  on public.backup_exclusions for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 9. RECOVERY JOBS
create table if not exists public.recovery_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  target_type text not null check (target_type in ('restore_to_account', 'download_pc', 'integrity_check')),
  target_provider text,
  file_ids uuid[] not null,
  file_count integer not null default 0,
  total_bytes bigint not null default 0,
  checksum_verified boolean not null default true,
  status text not null default 'completed' check (status in ('queued', 'verifying', 'completed', 'failed')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

alter table public.recovery_jobs enable row level security;

create policy "Users can manage own recovery jobs"
  on public.recovery_jobs for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 10. SVI CONVERSATIONS (Sky Vault Intelligence)
create table if not exists public.svi_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  tools_used text[] not null default '{}',
  pending_action jsonb,
  created_at timestamptz not null default now()
);

alter table public.svi_conversations enable row level security;

create policy "Users can manage own svi conversations"
  on public.svi_conversations for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 11. AUDIT LOG
create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  actor text not null check (actor in ('user', 'svi', 'system', 'android_worker')),
  action text not null,
  resource_type text not null,
  resource_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_log_user_created on public.audit_log(user_id, created_at desc);

alter table public.audit_log enable row level security;

create policy "Users can view own audit logs"
  on public.audit_log for select
  using (user_id = auth.uid());

create policy "Users can insert own audit logs"
  on public.audit_log for insert
  with check (user_id = auth.uid());

-- PG_CRON SCHEDULED BACKUP WINDOWS (~8:00 AM & ~8:00 PM)
-- Enqueues flexible window notifications for Android workers & flags stale runs.
select cron.schedule(
  'sky-vault-morning-window',
  '0 8 * * *',
  $$
    insert into public.audit_log (user_id, actor, action, resource_type, metadata)
    select user_id, 'system', 'backup_window_opened', 'backup_runs', '{"window": "08:00 AM Window"}'::jsonb
    from public.profiles;
  $$
);

select cron.schedule(
  'sky-vault-evening-window',
  '0 20 * * *',
  $$
    insert into public.audit_log (user_id, actor, action, resource_type, metadata)
    select user_id, 'system', 'backup_window_opened', 'backup_runs', '{"window": "08:00 PM Window"}'::jsonb
    from public.profiles;
  $$
);
