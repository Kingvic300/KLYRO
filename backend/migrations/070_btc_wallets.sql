-- The one Bitcoin address (native SegWit, bc1q…) each person's app derives from their passkey. Klyro holds no
-- Bitcoin key: this is only where a Bitcoin purchase is delivered and which address to read the balance of.
-- It is set once; a different address is refused, so a stolen sign-in cannot point purchases somewhere else.
create table btc_wallets (
  identity_id uuid primary key references identities (id) on delete cascade,
  address     text not null unique check (address ~ '^bc1q[02-9ac-hj-np-z]{38}$'),
  created_at  timestamptz not null default now()
);
