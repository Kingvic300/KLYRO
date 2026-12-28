-- Klyro as a guardian of the networks with no contract to enforce a wait: the recovery code cut in two. `klyro_half` is
-- Klyro's part (the person keeps the other), worthless alone; null when the person keeps the whole code. It is given out
-- only to a passkey the account on Stellar already accepts, so a lost device waits out the recovery there first.
alter table recovery_vaults add column if not exists klyro_half text check (klyro_half ~ '^[0-9a-f]{32}$');
-- The Sui address of the code's key, to be named as one that may sign for the wallet's Sui address.
alter table recovery_vaults add column if not exists sui_owner text check (sui_owner ~ '^0x[0-9a-f]{64}$');

-- Every Sui address a wallet's codes have had, so a replaced code is still recognised in the wallet's alias list.
create table if not exists sui_code_owners (
  address     text primary key,
  wallet      text not null,
  created_at  timestamptz not null default now()
);
create index if not exists sui_code_owners_wallet on sui_code_owners (wallet);
