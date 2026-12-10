-- Operator switches per chain and network (docs/MULTICHAIN_PLAN.md §3, milestone M-3).
--
-- No row means the chain runs as configured. A row with enabled = false pauses it: Klyro stops preparing
-- and submitting transactions on that chain, and GET /v1/chains says so. Addresses, balances and
-- history stay readable, and other chains are not affected. Set by staff (PUT /v1/admin/chains/...),
-- recorded in the audit log.
create table chains (
  chain       text not null,
  network     text not null,
  enabled     boolean not null default true,
  reason      text,
  updated_by  text,
  updated_at  timestamptz not null default now(),
  primary key (chain, network)
);
