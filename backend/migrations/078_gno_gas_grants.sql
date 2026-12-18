-- Klyro's one free GNOT top-up for each wallet, kept for good. The hash is saved before the transaction is broadcast.
create table gno_gas_grants (
  wallet      text primary key,
  gno_address text not null unique,
  ugnot       bigint not null check (ugnot > 0),
  gno_tx      text not null,
  created_at  timestamptz not null default now(),
  done_at     timestamptz
);
