-- Sky Vault Paystack Idempotency, Transaction Ledger & Webhook Event Log
-- Extends 202612040002_universal_providers_and_entitlements.sql

alter table public.subscriptions
  drop constraint if exists subscriptions_status_check;

alter table public.subscriptions
  add constraint subscriptions_status_check
  check (status in ('active', 'past_due', 'cancelled', 'pending', 'refunded', 'expired'));

-- Prevent duplicate gateway transaction processing at the database level
create unique index if not exists idx_subscriptions_unique_gateway_ref
  on public.subscriptions(gateway, gateway_reference)
  where gateway <> 'free';

create table if not exists public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_id text not null references public.plans(id),
  gateway text not null check (gateway in ('paystack', 'flutterwave')),
  reference text not null unique,
  billing_cycle text not null check (billing_cycle in ('monthly', 'annual')),
  expected_amount_kobo bigint not null check (expected_amount_kobo > 0),
  paid_amount_kobo bigint not null default 0,
  currency text not null default 'NGN',
  status text not null default 'pending' check (status in ('pending', 'completed', 'failed', 'abandoned', 'refunded')),
  failure_reason text,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.payment_transactions enable row level security;

create policy "Users can view own payment transactions"
  on public.payment_transactions for select
  using (user_id = auth.uid());

create table if not exists public.payment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  gateway text not null check (gateway in ('paystack', 'flutterwave')),
  event_key text not null unique,
  event_type text not null,
  reference text,
  signature_verified boolean not null default false,
  processed_at timestamptz not null default now()
);

alter table public.payment_webhook_events enable row level security;
-- Only service-role Edge Functions / server backend read or write webhook event logs
