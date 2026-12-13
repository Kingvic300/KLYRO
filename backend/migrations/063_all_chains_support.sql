-- Sends on Sui and the Ethereum-family chains were not recorded anywhere. Starknet and Solana already are.
create table if not exists chain_events (
  id           bigint generated always as identity primary key,
  chain        text not null,
  network      text,
  wallet       text not null,
  from_address text,
  to_address   text,
  asset        text,
  amount       text,
  tx_hash      text,
  status       text not null check (status in ('pending', 'confirmed', 'failed')),
  error        text,
  at           timestamptz not null default now()
);
create index if not exists chain_events_by_wallet on chain_events (wallet, id desc);

-- Solana's indexed activity, in the same shape. Lamports become SOL; token units are left out.
create or replace view solana_events as
  select v.id, a.address as wallet, v.network, case when v.kind like 'transfer%' then 'transfer' else v.kind end as kind,
         case when v.kind = 'transfer_sol' then 'SOL' when v.kind = 'transfer_token' then 'token' end as asset,
         case when v.kind = 'transfer_sol' and v.detail->>'lamports' ~ '^[0-9]+$' then trim_scale((v.detail->>'lamports')::numeric / 1000000000)::text end as amount,
         v.signature as tx_hash, v.status, coalesce(v.block_time, v.created_at) as at
    from activity v join accounts a on a.id = v.account_id;

-- What happened in any wallet on any chain, for counting.
create or replace view all_events as
  select address as wallet, 'stellar'::text as chain, kind, status, at, detail->'action'->>'asset' as asset, detail->'action'->>'amount' as amount from stellar_events
  union all select wallet, 'starknet', kind, status, at, detail->'action'->>'asset', detail->'action'->>'amount' from starknet_events
  union all select wallet, chain, 'transfer', status, at, asset, amount from chain_events
  union all select wallet, 'solana', kind, status, at, asset, amount from solana_events;

-- Messages between a person and Klyro's staff.
create table if not exists support_threads (
  id         text primary key,
  address    text not null,
  subject    text not null,
  status     text not null default 'open' check (status in ('open', 'closed')),
  last_from  text not null default 'user' check (last_from in ('user', 'staff')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists support_threads_by_wallet on support_threads (address, updated_at desc);
create table if not exists support_messages (
  id         bigint generated always as identity primary key,
  thread_id  text not null references support_threads(id) on delete cascade,
  from_staff boolean not null,
  author     text not null,
  body       text not null,
  created_at timestamptz not null default now()
);
create index if not exists support_messages_by_thread on support_messages (thread_id, id);
