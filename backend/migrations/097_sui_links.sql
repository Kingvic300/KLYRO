-- Money sent as a claim link on Sui. The coins are in the zkSend contract, under the link's address: Sui says whether a link is still
-- open, this table says who made it and what it was for. The link's key is never sent to Klyro.
create table sui_links (
  key         text primary key,
  wallet      text not null,
  sender      text not null,
  network     text not null,
  asset       text not null check (asset in ('SUI', 'USDC')),
  amount      text not null,
  note        text,
  -- 'preparing' until it is seen on Sui.
  status      text not null default 'preparing' check (status in ('preparing', 'open', 'claimed', 'cancelled')),
  claimed_to  text,
  claim_tx    text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index sui_links_by_wallet on sui_links (wallet, created_at desc);
