-- Receiving BTC, USDT and USDC from other chains into a Klyro account, as USDC on Stellar,
-- through NEAR Intents 1Click (src/service/stellar/bridge-in.ts):
--   1. A quote: 1Click gives a one-time deposit address on the source chain.
--   2. The sender pays it from any wallet or exchange. A failed swap is refunded by 1Click to
--      `refund_to`, the sender's own address on the source chain; Klyro never holds it.
--   3. 1Click delivers USDC to Klyro's paymaster on Stellar. Klyro checks that exact Stellar
--      transaction for the USDC actually received, then credits the account, once.
create table bridge_in_orders (
  id               text primary key,
  address          text not null,
  network          text not null,
  provider         text not null default '1click',
  origin_asset     text not null,
  origin_chain     text not null,
  origin_symbol    text not null,
  origin_decimals  integer not null,
  amount_in        text not null,
  refund_to        text not null,
  deposit_address  text not null,
  deposit_memo     text,
  amount_out       text not null,
  min_amount_out   text not null,
  fee_bps          integer not null,
  status           text not null default 'awaiting_deposit' check (status in ('awaiting_deposit', 'deposited', 'processing', 'incomplete', 'received', 'credited', 'refunded', 'failed', 'expired', 'requires_attention')),
  origin_tx        text,
  dest_tx          text unique,
  received_units   text,
  fee_units        text,
  credit_tx        text,
  error            text,
  deadline         timestamptz not null,
  checked_at       timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index bridge_in_by_account on bridge_in_orders (address, created_at desc);
create index bridge_in_open on bridge_in_orders (checked_at) where status in ('awaiting_deposit', 'deposited', 'processing', 'incomplete', 'received');

-- One payment record each.
alter table payment_intents drop constraint payment_intents_source_check;
alter table payment_intents add constraint payment_intents_source_check check (source in ('cashout', 'onramp', 'bill', 'bridge', 'cctp', 'bridge_in'));
alter table payment_intents drop constraint payment_intents_kind_check;
alter table payment_intents add constraint payment_intents_kind_check check (kind in ('cash_out', 'buy', 'bill', 'bridge', 'cross_chain', 'receive_crypto'));
-- Routine checks only touch checked_at: re-project on real changes only.
create trigger bridge_in_orders_payment_new after insert on bridge_in_orders for each row execute function payment_enqueue('bridge_in');
create trigger bridge_in_orders_payment after update on bridge_in_orders for each row
  when (old.status is distinct from new.status or old.origin_tx is distinct from new.origin_tx or old.dest_tx is distinct from new.dest_tx or old.credit_tx is distinct from new.credit_tx or old.error is distinct from new.error)
  execute function payment_enqueue('bridge_in');
