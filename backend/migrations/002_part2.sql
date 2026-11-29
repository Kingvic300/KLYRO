-- Klyro backend, Part 2: recovery coordination, email, notifications, app keys, naira orders.

create table recovery_requests (
  id                uuid primary key,
  account_id        bigint not null references accounts(id),
  network           text not null check (network in ('devnet', 'mainnet')),
  recovery_pda      text not null,
  new_public_key    text not null,                -- base64url 33-byte compressed P-256
  kind              text not null check (kind in ('webauthn', 'browser')),
  credential_id     text not null,                -- of the new signer, recorded on rotation
  rp_id             text not null,
  epoch             integer not null check (epoch >= 0),
  status            text not null check (status in ('pending', 'executing', 'executed', 'cancelled', 'stale')),
  approvals         integer not null default 0,
  threshold         integer not null,
  executable_at     timestamptz,
  initiate_signature text,
  execute_signature  text,
  error             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create unique index recovery_live on recovery_requests (network, recovery_pda) where status in ('pending', 'executing');
create index recovery_account on recovery_requests (account_id, created_at desc);

create table recovery_approvals (
  request_id      uuid not null references recovery_requests(id),
  guardian        text not null,
  guardian_index  integer not null,
  signature       text not null,                -- Ed25519 over the approval message (base64url)
  via             text not null check (via in ('wallet', 'email')),
  tx_signature    text,
  status          text not null check (status in ('pending', 'confirmed', 'failed')),
  at              timestamptz not null default now(),
  primary key (request_id, guardian)
);

-- One verified email per account. guardian_key_ref points into the key store, never a key.
create table emails (
  account_id        bigint primary key references accounts(id),
  address           text not null check (length(address) <= 254),
  verified_at       timestamptz,
  guardian_key_ref  text,
  guardian_pubkey   text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Codes are stored only as HMAC digests. Bound to account, address, purpose and (for recovery) the request.
create table email_codes (
  id           uuid primary key,
  account_id   bigint not null references accounts(id),
  address      text not null,
  purpose      text not null check (purpose in ('verify_email', 'recovery_approval')),
  recovery_id  uuid references recovery_requests(id),
  code_hash    bytea not null,
  attempts     integer not null default 0 check (attempts between 0 and 5),
  expires_at   timestamptz not null,
  consumed_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index email_codes_lookup on email_codes (account_id, purpose, created_at desc);

create table notification_prefs (
  account_id     bigint primary key references accounts(id),
  email_alerts   boolean not null default true,
  push_alerts    boolean not null default false,
  daily_summary  boolean not null default false,
  updated_at     timestamptz not null default now()
);

create table notifications (
  id               uuid primary key,
  account_id       bigint not null references accounts(id),
  kind             text not null,
  channel          text not null check (channel in ('email', 'push')),
  dedupe_key       text not null unique,
  data             jsonb not null default '{}',
  status           text not null check (status in ('pending', 'sent', 'failed', 'dead', 'skipped')),
  attempts         integer not null default 0,
  next_attempt_at  timestamptz not null default now(),
  last_error       text,
  sent_at          timestamptz,
  created_at       timestamptz not null default now()
);
create index notifications_due on notifications (next_attempt_at) where status in ('pending', 'failed');

-- Opaque cancellation links. Opening one only shows the request; cancelling needs a passkey signature.
create table cancel_links (
  token_hash   bytea primary key,
  request_id   uuid not null references recovery_requests(id),
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now()
);

-- App credentials: "kk_<prefix>_<secret>", stored as SHA-256. Scopes: relay, sponsor:read, sponsor:admin.
create table app_keys (
  id            uuid primary key,
  sponsor_id    bigint not null references sponsors(id),
  prefix        text not null unique,
  key_hash      bytea not null unique,
  scopes        text[] not null check (scopes <@ array['relay', 'sponsor:read', 'sponsor:admin']::text[] and cardinality(scopes) > 0),
  label         text,
  expires_at    timestamptz,
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz not null default now()
);
create index app_keys_sponsor on app_keys (sponsor_id);

-- Naira rails (provider-agnostic records; no live provider is enabled). NIN, BVN and bank details are never stored.
create table ngn_customers (
  account_id       bigint primary key references accounts(id),
  customer_ref     text not null unique,
  nin_verified_at  timestamptz,
  created_at       timestamptz not null default now()
);
create table ngn_quotes (
  id           uuid primary key,
  account_id   bigint not null references accounts(id),
  kind         text not null check (kind in ('onramp', 'offramp', 'bill')),
  rate_ngn_per_usdc  numeric(20, 6) not null check (rate_ngn_per_usdc > 0),
  amount_ngn   bigint not null check (amount_ngn > 0),           -- kobo
  amount_usdc  bigint not null check (amount_usdc > 0),          -- base units (6 dp)
  provider_quote_ref text,
  expires_at   timestamptz not null,
  used_at      timestamptz,
  created_at   timestamptz not null default now()
);
create table ngn_orders (
  id              uuid primary key,
  account_id      bigint not null references accounts(id),
  kind            text not null check (kind in ('onramp', 'offramp', 'bill')),
  our_ref         text not null unique,
  idempotency_key text not null,
  request_hash    bytea not null,
  quote_id        uuid references ngn_quotes(id),
  linq_order_id   text unique,
  status          text not null check (status in ('created', 'awaiting_payment', 'awaiting_deposit', 'processing', 'completed', 'failed', 'expired', 'unknown')),
  amount_ngn      bigint not null,
  amount_usdc     bigint not null,
  settlement_address text,                          -- vault token account (onramp)
  last_event_at   timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (account_id, idempotency_key)
);
create table webhook_events (
  provider     text not null,
  event_id     text not null,
  order_ref    text,
  received_at  timestamptz not null default now(),
  primary key (provider, event_id)
);
