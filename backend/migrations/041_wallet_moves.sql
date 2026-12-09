-- Moving USDC between a wallet's own accounts on different networks (through 1Click), so the wallet
-- can spend its whole balance wherever a payment goes.
create table wallet_moves (
  id              text primary key,
  wallet          text not null,
  from_network    text not null check (from_network in ('stellar', 'starknet')),
  to_network      text not null check (to_network in ('stellar', 'starknet')),
  asset           text not null,
  amount_in       text not null,
  amount_out      text not null,
  min_amount_out  text not null,
  -- Where the wallet pays (1Click's deposit address; a muxed M address on Stellar).
  pay_to          text not null,
  deposit_address text not null,
  deposit_memo    text,
  -- Who receives on the destination: the wallet's own account, or Klyro's paymaster, which forwards
  -- to the wallet's Stellar account (1Click cannot pay a Stellar contract account).
  recipient       text not null,
  deadline        timestamptz not null,
  status          text not null default 'awaiting_deposit' check (status in ('awaiting_deposit', 'deposited', 'processing', 'forwarding', 'success', 'incomplete', 'refunding', 'refunded', 'failed', 'expired')),
  deposit_tx      text,
  dest_tx         text,
  forward_tx      text,
  refund_amount   text,
  refund_tx       text,
  error           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index wallet_moves_by_wallet on wallet_moves (wallet, created_at desc);
create index wallet_moves_open on wallet_moves (status) where status in ('deposited', 'processing', 'forwarding', 'incomplete', 'refunding');
