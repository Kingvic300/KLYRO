-- Disputes: a person says a transaction went wrong. One open dispute per transaction per wallet.
-- Some answer themselves (the money was already sent back); the rest wait for staff in the admin inbox.
create table if not exists transaction_disputes (
  id           text primary key,
  address      text not null,
  tx_hash      text not null,
  reason       text not null check (reason in ('not_received', 'wrong_amount', 'wrong_recipient', 'not_me', 'refund_missing', 'other')),
  details      text not null default '',
  status       text not null default 'open' check (status in ('open', 'resolved', 'declined')),
  answer       text,
  answered_by  text,
  answered_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists transaction_disputes_one_open on transaction_disputes (address, tx_hash) where status = 'open';
create index if not exists transaction_disputes_address on transaction_disputes (address, created_at desc);
create index if not exists transaction_disputes_open on transaction_disputes (status) where status = 'open';
