-- The Gno address a phone made from the passkey, so every device of the wallet shows it. Set once. Never a key.
create table gno_wallets (
  identity_id uuid primary key references identities (id) on delete cascade,
  address     text not null check (address ~ '^g1[02-9ac-hj-np-z]{38}$'),
  created_at  timestamptz not null default now()
);
