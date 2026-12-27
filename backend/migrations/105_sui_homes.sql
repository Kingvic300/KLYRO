-- A wallet's Sui address, kept when its passkeys or guardians change: the address that was given Sui's own address
-- aliases (0x2::address_alias), so the account of the wallet's keys now signs for it. Sui is the truth about who signs.
create table sui_homes (
  address     text primary key,
  wallet      text not null,
  network     text not null,
  created_at  timestamptz not null default now()
);
create index sui_homes_wallet on sui_homes (wallet, network, created_at desc);

-- A rescue out of a kept address is signed by the account its aliases name, not by the address's first keys.
alter table sui_rescues add column signer_address text;
