-- Klyro on Stellar: accounts, device labels, the security timeline, payment requests,
-- recurring payments (session-key based) and outgoing webhooks.

create table stellar_accounts (
  address       text primary key,
  network       text not null,
  public_key    bytea not null,
  credential_id text not null,
  created_at    timestamptz not null default now()
);
create index stellar_accounts_key on stellar_accounts (network, public_key);

-- Labels and history for the passkeys (devices) on an account. The contract holds the keys.
create table stellar_devices (
  address       text not null references stellar_accounts (address) on delete cascade,
  public_key    bytea not null,
  credential_id text,
  label         text not null,
  added_at      timestamptz not null default now(),
  last_used_at  timestamptz,
  removed_at    timestamptz,
  primary key (address, public_key)
);

-- Security timeline: sign-ins, device changes, settings, approvals, recoveries and transfers.
create table stellar_events (
  id        bigserial primary key,
  address   text not null,
  kind      text not null,
  title     text not null,
  detail    jsonb,
  tx_hash   text,
  status    text not null default 'confirmed' check (status in ('pending', 'confirmed', 'failed')),
  ip_hash   text,
  at        timestamptz not null default now()
);
create index stellar_events_by_account on stellar_events (address, id desc);
create index stellar_events_by_tx on stellar_events (tx_hash) where tx_hash is not null;

create table payment_requests (
  id             text primary key,
  network        text not null,
  to_address     text not null,
  asset          text not null,
  amount         text,
  memo           text,
  status         text not null default 'open' check (status in ('open', 'pending', 'paid', 'failed', 'expired', 'refunded')),
  paid_tx        text,
  paid_by        text,
  webhook_url    text,
  webhook_secret text,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz,
  paid_at        timestamptz
);
create index payment_requests_to on payment_requests (to_address, created_at desc);

create table stellar_recurring (
  id                 text primary key,
  address            text not null references stellar_accounts (address) on delete cascade,
  to_address         text not null,
  asset              text not null,
  amount             text not null,
  every_secs         integer not null check (every_secs >= 60),
  next_at            timestamptz not null,
  ends_at            timestamptz not null,
  session_public     text not null,
  session_secret_enc text not null,
  label              text,
  active             boolean not null default true,
  runs               integer not null default 0,
  last_tx            text,
  last_error         text,
  created_at         timestamptz not null default now()
);
create index stellar_recurring_due on stellar_recurring (next_at) where active;

create table webhook_deliveries (
  id         bigserial primary key,
  url        text not null,
  secret     text not null,
  event      text not null,
  payload    jsonb not null,
  status     text not null default 'pending' check (status in ('pending', 'delivered', 'dead')),
  attempts   integer not null default 0,
  last_error text,
  next_at    timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index webhook_deliveries_due on webhook_deliveries (next_at) where status = 'pending';
