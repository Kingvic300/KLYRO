-- The gas treasury's moves between Klyro's gas wallets (service/treasury): each one a 1Click swap or
-- bridge from one chain's gas wallet to another's (or the same chain's, fees into gas), or a top-up of
-- an EVM paymaster's deposit. Kept for the books and so nothing is ever sent twice.
create table if not exists treasury_moves (
  id text primary key,
  kind text not null check (kind in ('swap', 'bridge', 'deposit')),
  from_chain text not null,
  to_chain text not null,
  asset text not null check (asset in ('gas', 'usdc')),
  usd numeric not null,
  amount_in text not null,
  origin_asset text,
  dest_asset text,
  deposit_address text,
  deposit_memo text,
  deposit_tx text,
  expected_out text,
  status text not null check (status in ('quoted', 'sending', 'sent', 'done', 'failed', 'refunded', 'stuck')),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists treasury_moves_open on treasury_moves (status) where status in ('quoted', 'sending', 'sent');
create index if not exists treasury_moves_day on treasury_moves (created_at);
