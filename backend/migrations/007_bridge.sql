-- Bridging out of Stellar through NEAR Intents 1Click.
create table bridge_orders (
  id              text primary key,
  address         text not null,
  network         text not null,
  asset           text not null check (asset in ('XLM', 'USDC')),
  amount_in       text not null,
  dest_asset      text not null,
  dest_chain      text not null,
  dest_symbol     text not null,
  recipient       text not null,
  deposit_address text not null,
  deposit_memo    text not null,
  pay_to          text not null,
  amount_out      text not null,
  min_amount_out  text not null,
  dest_decimals   integer not null,
  deadline        timestamptz not null,
  status          text not null default 'awaiting_deposit' check (status in ('awaiting_deposit', 'deposited', 'processing', 'success', 'incomplete', 'refunding', 'refunded', 'failed', 'expired')),
  deposit_tx      text,
  dest_tx         text,
  refund_amount   text,
  refund_tx       text,
  error           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (deposit_address, deposit_memo)
);
create index bridge_orders_by_account on bridge_orders (address, created_at desc);
create index bridge_orders_open on bridge_orders (status) where status in ('deposited', 'processing', 'incomplete', 'refunding');
