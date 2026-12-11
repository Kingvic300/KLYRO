-- Every Sui account a wallet has had: a Sui multisig of its passkeys (devices) and its guardians'
-- passkeys. The address changes whenever a device or guardian changes, so earlier ones are kept with
-- their keys: funds left there are moved out by one of its devices, or (after recovery) its guardians.
create table if not exists sui_accounts (
  address text primary key,
  wallet text not null,
  network text not null,
  devices text[] not null,          -- base64 of 33-byte passkey keys
  guardians text[] not null default '{}',
  threshold int not null,
  created_at timestamptz not null default now()
);
create index if not exists sui_accounts_wallet on sui_accounts (wallet, created_at desc);
create index if not exists sui_accounts_guardians on sui_accounts using gin (guardians);

-- A guardian rescue: one transfer out of a wallet's earlier Sui account into its current one, signed
-- by guardians one at a time until their weight reaches the threshold.
create table if not exists sui_rescues (
  id text primary key,
  ward text not null,
  from_address text not null references sui_accounts (address),
  to_address text not null,
  asset text not null,
  amount text not null,
  tx_bytes text not null,
  challenge text not null,
  signatures jsonb not null default '{}'::jsonb,  -- guardian key (base64) -> its passkey signature
  status text not null default 'collecting',       -- collecting, sent, failed, expired
  digest text,
  error text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists sui_rescues_ward on sui_rescues (ward, status);
