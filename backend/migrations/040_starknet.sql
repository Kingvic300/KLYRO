-- Klyro on Starknet. Every Klyro wallet (a Stellar account) also has a passkey account on
-- Starknet, derived from the same passkey; this links the two and keeps the Starknet history.

create table starknet_accounts (
  address         text primary key,
  network         text not null,
  -- The Klyro wallet this account belongs to. One Starknet account per wallet and network.
  wallet          text not null,
  public_key      bytea not null,
  rp_id           text not null,
  deployed_at     timestamptz,
  created_at      timestamptz not null default now(),
  unique (wallet, network)
);

-- Starknet history: payments, settings and failures. Same shape as stellar_events.
create table starknet_events (
  id        bigserial primary key,
  address   text not null,
  wallet    text not null,
  kind      text not null,
  title     text not null,
  detail    jsonb,
  tx_hash   text,
  status    text not null default 'confirmed' check (status in ('pending', 'confirmed', 'failed')),
  ip_hash   text,
  at        timestamptz not null default now()
);
create index starknet_events_by_wallet on starknet_events (wallet, id desc);
create index starknet_events_by_tx on starknet_events (tx_hash) where tx_hash is not null;
