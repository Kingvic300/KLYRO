-- Klyro backend, Part 1 schema. Postgres is the source of truth for everything off-chain.
-- Addresses are base58 text, amounts are integer base units (bigint / numeric), times are timestamptz (UTC).

create table accounts (
  id            bigserial primary key,
  network       text not null check (network in ('devnet', 'mainnet')),
  address       text not null,
  vault         text not null,
  bump          smallint not null check (bump between 0 and 255),
  program_id    text not null,
  verified_at   timestamptz not null,           -- last time the on-chain account was read and matched
  created_at    timestamptz not null default now(),
  unique (network, address)
);

-- Signers mirror the on-chain signer list. credential_id is how a passkey finds its account on a new device.
create table signers (
  id             bigserial primary key,
  account_id     bigint not null references accounts(id),
  network        text not null check (network in ('devnet', 'mainnet')),
  credential_id  text not null,                 -- base64url
  public_key     text not null,                 -- base64url, 33-byte compressed P-256
  kind           text not null check (kind in ('webauthn', 'browser')),
  rp_id          text not null,
  sign_count     bigint not null default 0 check (sign_count >= 0),
  added_at       timestamptz not null default now(),
  removed_at     timestamptz,
  -- credential ids are not covered by WebAuthn signatures, so they are NOT unique here: one id
  -- may map to several keys/accounts, and sign-in tries each; only the key that verifies wins.
  unique (account_id, public_key)
);
create index signers_credential on signers (network, credential_id) where removed_at is null;
create index signers_account on signers (account_id) where removed_at is null;

-- Single-use, short-lived challenges. Consumed atomically with UPDATE ... WHERE consumed_at IS NULL.
create table auth_challenges (
  id             uuid primary key,
  challenge      text not null unique,          -- base64url of 32 random bytes
  purpose        text not null check (purpose in ('session', 'register', 'lookup')),
  network        text not null check (network in ('devnet', 'mainnet')),
  credential_id  text,
  expires_at     timestamptz not null,
  consumed_at    timestamptz,
  created_at     timestamptz not null default now()
);
create index auth_challenges_expiry on auth_challenges (expires_at);

-- Server sign-in sessions (not on-chain session keys). Tokens are stored only as SHA-256 digests.
create table sessions_auth (
  id                  uuid primary key,
  family_id           uuid not null,
  account_id          bigint not null references accounts(id),
  network             text not null check (network in ('devnet', 'mainnet')),
  credential_id       text not null,
  access_hash         bytea not null unique,
  access_expires_at   timestamptz not null,
  refresh_hash        bytea not null unique,
  refresh_expires_at  timestamptz not null,     -- absolute end of the family (7 days after sign-in)
  rotated_at          timestamptz,              -- refresh token already exchanged; reuse revokes the family
  revoked_at          timestamptz,
  revoke_reason       text,
  created_at          timestamptz not null default now()
);
create index sessions_family on sessions_auth (family_id);
create index sessions_account_live on sessions_auth (account_id) where revoked_at is null;
create index sessions_credential on sessions_auth (network, credential_id) where revoked_at is null;

create table sponsors (
  id                      bigserial primary key,
  name                    text not null unique,
  api_key_hash            bytea unique,          -- null for the first-party web app
  is_default              boolean not null default false,
  enabled                 boolean not null default true,
  max_fee_lamports        bigint not null check (max_fee_lamports > 0),
  daily_tx_per_user       integer not null check (daily_tx_per_user >= 0),
  daily_tx_per_app        integer not null check (daily_tx_per_app >= 0),
  daily_lamports_per_app  bigint not null check (daily_lamports_per_app >= 0),
  created_at              timestamptz not null default now()
);
create unique index sponsors_one_default on sponsors (is_default) where is_default;

-- Durable cap accounting. Reservations are taken atomically before a fee is paid and
-- reconciled to the actual on-chain fee afterwards.
create table sponsor_usage (
  sponsor_id         bigint not null references sponsors(id),
  account_id         bigint not null references accounts(id),
  day                date not null,
  tx_count           integer not null default 0 check (tx_count >= 0),
  lamports_reserved  bigint not null default 0 check (lamports_reserved >= 0),
  lamports_spent     bigint not null default 0 check (lamports_spent >= 0),
  primary key (sponsor_id, account_id, day)
);
create table sponsor_daily (
  sponsor_id         bigint not null references sponsors(id),
  day                date not null,
  tx_count           integer not null default 0 check (tx_count >= 0),
  lamports_reserved  bigint not null default 0 check (lamports_reserved >= 0),
  lamports_spent     bigint not null default 0 check (lamports_spent >= 0),
  primary key (sponsor_id, day)
);

-- One row per signed action. Durable idempotency: unique per (account, key), and the same signed
-- message can never be relayed twice (unique per (network, message_hash)).
create table relay_jobs (
  id                    uuid primary key,
  account_id            bigint not null references accounts(id),
  network               text not null check (network in ('devnet', 'mainnet')),
  kind                  text not null check (kind in ('action', 'create')),
  sponsor_id            bigint references sponsors(id),
  idempotency_key       text not null check (length(idempotency_key) between 8 and 128),
  request_hash          bytea not null,
  message_hash          bytea not null,
  action_type           text not null,
  action                jsonb not null,
  nonce                 numeric(20, 0) not null check (nonce >= 0),
  credential_id         text not null,
  status                text not null check (status in ('received', 'reserved', 'signed', 'submitted', 'confirmed', 'failed', 'expired', 'unknown')),
  fee_mode              text not null check (fee_mode in ('sponsored', 'vault')),
  reserved_lamports     bigint not null default 0 check (reserved_lamports >= 0),
  sponsor_day           date,                    -- UTC day the reservation was taken against
  fee_lamports          bigint check (fee_lamports >= 0),
  signature             text,
  slot                  bigint,
  error                 text,
  error_code            text,
  attempts              integer not null default 0 check (attempts between 0 and 3),
  reconciled            boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  confirmed_at          timestamptz,
  unique (account_id, idempotency_key)
);
-- The same signed message can be live at most once. A job that failed or expired without
-- executing may be relayed again (the on-chain nonce still allows it to run at most once).
create unique index relay_jobs_live_message on relay_jobs (network, message_hash) where status not in ('failed', 'expired');
-- One live job per account nonce: only one action per nonce can ever execute, so sponsoring a
-- second, different action with the same nonce would only pay for a transaction doomed to fail.
create unique index relay_jobs_live_nonce on relay_jobs (account_id, nonce) where status not in ('failed', 'expired');
create index relay_jobs_open on relay_jobs (status) where status in ('received', 'reserved', 'signed', 'submitted', 'unknown');

-- Every signed transaction we created, persisted BEFORE it is sent, so a crash can never
-- lose track of a transaction that might land.
create table relay_attempts (
  id                       bigserial primary key,
  job_id                   uuid not null references relay_jobs(id),
  attempt                  integer not null check (attempt between 1 and 3),
  signature                text not null unique,
  tx_base64                text not null,
  blockhash                text not null,
  last_valid_block_height  bigint not null,
  status                   text not null check (status in ('signed', 'sent', 'landed', 'dropped')),
  error                    text,
  sent_at                  timestamptz,
  created_at               timestamptz not null default now(),
  unique (job_id, attempt)
);

create table activity (
  id          bigserial primary key,
  account_id  bigint not null references accounts(id),
  network     text not null check (network in ('devnet', 'mainnet')),
  kind        text not null,
  signature   text not null,
  ix_index    integer not null,
  slot        bigint,
  block_time  timestamptz,
  status      text not null check (status in ('confirmed', 'failed')),
  detail      jsonb not null default '{}',
  source      text not null check (source in ('relayer', 'indexer')),
  created_at  timestamptz not null default now(),
  unique (account_id, signature, ix_index)
);
create index activity_feed on activity (account_id, id desc);

create table indexer_checkpoints (
  network         text not null,
  address         text not null,
  last_signature  text,
  last_slot       bigint,
  updated_at      timestamptz not null default now(),
  primary key (network, address)
);

create sequence contacts_sync_seq;
create table contacts (
  account_id             bigint not null references accounts(id),
  id                     uuid not null,
  name                   text not null check (length(name) between 1 and 80),
  address                text not null,
  sol_name               text,
  note                   text check (length(note) <= 500),
  resolved_owner         text,          -- owner of sol_name when the contact was saved
  name_owner_changed_to  text,          -- set when sol_name now resolves elsewhere; address is never changed silently
  name_checked_at        timestamptz,
  version                integer not null default 1 check (version >= 1),
  sync_seq               bigint not null default nextval('contacts_sync_seq'),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  deleted_at             timestamptz,
  primary key (account_id, id)
);
create index contacts_sync on contacts (account_id, sync_seq);

create table audit_log (
  id       bigserial primary key,
  actor    text not null,
  action   text not null,
  target   text,
  network  text,
  detail   jsonb,
  ip_hash  text,
  at       timestamptz not null default now()
);
create function audit_log_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log is append-only';
end $$;
create trigger audit_log_no_change before update or delete on audit_log for each row execute function audit_log_append_only();
