-- Deposits to a Klyro wallet through one shared G account and a per-wallet memo (exchanges and
-- wallets that can only pay G addresses). Klyro forwards each deposit to the wallet.

-- The memo (a 64-bit ID) that routes deposits to a wallet. Numbers start high so they never look like
-- small values someone might type by mistake.
create sequence stellar_deposit_memo_seq start 10000001;
create table stellar_deposit_memos (
  address     text primary key,
  memo        bigint not null unique default nextval('stellar_deposit_memo_seq'),
  created_at  timestamptz not null default now()
);

-- Every incoming payment to the deposit account, once (op_id is Horizon's operation ID).
create table stellar_deposits (
  op_id        text primary key,
  tx_hash      text not null,
  from_address text,
  asset        text not null,
  amount       text not null,
  memo         text,
  address      text,
  status       text not null check (status in ('forwarding', 'forwarded', 'unmatched', 'failed')),
  forward_tx   text,
  error        text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index stellar_deposits_by_address on stellar_deposits (address, created_at desc);
create index stellar_deposits_open on stellar_deposits (status) where status in ('forwarding', 'unmatched', 'failed');
