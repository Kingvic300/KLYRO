-- Klyro collects first, then forwards: cash-outs, bridges and app payouts are paid to Klyro (the
-- amount plus Klyro's fee), and Klyro sends the amount on to Linq or the bridge. Nobody is shown
-- the provider's deposit address, so the fee can't be skipped.

-- Memos on the deposit account for orders and developer top-ups, far above wallet memos.
create sequence order_deposit_memo_seq start 1000000000000000;

alter table cashout_orders add column fee_usdc text;
alter table cashout_orders add column request_id text unique references payment_requests (id);
-- An app payout is funded by a payment to the deposit account with this memo.
alter table cashout_orders add column deposit_memo bigint unique;

alter table bridge_orders add column fee text;
alter table bridge_orders add column request_id text unique references payment_requests (id);

-- Prepaid developer balance, in US dollars (USDC). API calls past the free tier and the fee on
-- payments to apps are taken from it; the API stops when it runs out.
create table dev_balances (
  owner       text primary key,
  usd         numeric not null default 0,
  topup_memo  bigint not null unique default nextval('order_deposit_memo_seq'),
  updated_at  timestamptz not null default now()
);
create table dev_topups (
  op_id      text primary key references stellar_deposits (op_id),
  owner      text not null,
  usd        numeric not null,
  tx_hash    text not null,
  created_at timestamptz not null default now()
);
create index dev_topups_by_owner on dev_topups (owner, created_at desc);
