-- Sending XLM to a Stellar account that does not exist yet. A Klyro wallet (a contract) cannot
-- create one, so the XLM is paid to Klyro, and Klyro's paymaster creates the account with it
-- (create_account); if that fails, the XLM goes back to the sender.
create table account_activations (
  id          text primary key,
  address     text not null,
  network     text not null,
  recipient   text not null,
  amount      text not null,
  request_id  text not null unique,
  status      text not null default 'awaiting_deposit',
  created_tx  text,
  refund_tx   text,
  error       text,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index account_activations_address on account_activations (address, created_at desc);
