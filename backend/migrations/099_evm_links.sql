-- Money sent as a claim link on Base, Monad or another EVM network. The money waits in a smart wallet of the link's own (`address`): the
-- network says whether it is still there, this table says who made it and what it was for. The link's key is never sent to Klyro.
create table evm_links (
  -- The address of the link's key.
  key         text primary key,
  address     text not null unique,
  wallet      text not null,
  -- The maker's wallet on that network, which can take the money back.
  sender      text not null,
  network     text not null,
  asset       text not null check (asset in ('native', 'USDC')),
  amount      text not null,
  note        text,
  -- 'preparing' until the money is seen on the network.
  status      text not null default 'preparing' check (status in ('preparing', 'open', 'claimed', 'cancelled')),
  claimed_to  text,
  claim_tx    text,
  -- Claims Klyro paid gas for. Capped, so a link cannot be used to burn gas.
  tries       integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index evm_links_by_wallet on evm_links (wallet, created_at desc);
