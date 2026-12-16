-- USDC a person burned from their own EVM wallet (Monad) so Circle's forwarder mints it on Stellar into their Klyro account.
-- Klyro never holds these funds: it follows Circle's attestation and submits the mint (the Stellar fee is Klyro's).
create table cctp_burns (
  id           text primary key,
  address      text not null,                 -- the Klyro (Stellar) account that receives it
  network      text not null,                 -- evm network id the burn was made on
  amount       text not null,                 -- USDC, 6 decimals, as burned
  burn_tx      text not null unique,
  status       text not null default 'burning' check (status in ('burning', 'minting', 'minted', 'failed')),
  mint_tx      text,
  minted_units text,                          -- Stellar USDC units (7 decimals) credited
  attempts     int  not null default 0,
  error        text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index cctp_burns_address on cctp_burns (address, created_at desc);
create index cctp_burns_open on cctp_burns (status) where status in ('burning', 'minting');
