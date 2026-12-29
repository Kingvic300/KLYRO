-- The one Solana address each person's app works out from their Bitcoin key, on their device. Klyro holds no key. Set once:
-- a different address is refused, so a stolen sign-in cannot point payments somewhere else.
create table sol_wallets (
  identity_id uuid primary key references identities (id) on delete cascade,
  address     text not null unique check (address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  created_at  timestamptz not null default now()
);
