-- Cashing out USDC from a Klyro account on Stellar to a Nigerian bank account, through Linq.
create table cashout_orders (
  id              text primary key,
  address         text not null,
  network         text not null,
  linq_order_id   text unique,
  amount_ngn      text not null,
  amount_usdc     text not null,
  rate            text not null,
  bank_code       text not null,
  bank_name       text not null,
  account_last4   text not null,
  account_name    text not null,
  pay_to          text not null,
  deadline        timestamptz not null,
  status          text not null default 'awaiting_deposit' check (status in ('awaiting_deposit', 'deposited', 'processing', 'success', 'refund_due', 'refunding', 'refunded', 'failed', 'expired')),
  linq_status     text,
  deposit_tx      text,
  paid_ngn        text,
  refund_amount   text,
  refund_from_tx  text unique,
  refund_tx       text,
  error           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index cashout_orders_by_account on cashout_orders (address, created_at desc);
create index cashout_orders_open on cashout_orders (status) where status in ('awaiting_deposit', 'deposited', 'processing', 'refund_due', 'refunding');
