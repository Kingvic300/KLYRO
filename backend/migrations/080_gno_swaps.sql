-- GNOT on Gno.land to USDC on Solana: a send over Gno's bridge (gno_bridge_transfers), then a swap the person's own Solana
-- wallet signs. Klyro never holds these funds. The bridge half is read from its own row; this one is only the Solana half.
create table gno_swaps (
  id           text primary key,
  address      text not null,                 -- the Klyro (Stellar) account it is listed under
  transfer_id  text not null unique references gno_bridge_transfers (id),
  status       text not null default 'waiting' check (status in ('waiting', 'swapping', 'done')),
  since_slot   bigint,                        -- the swap being signed cannot be older than this
  last_height  bigint,                        -- past this Solana block it can never be sent
  sol_tx       text unique,                   -- one Solana transaction settles one swap
  usdc         text,                          -- 6 decimals, read from that transaction
  return_id    text references gno_bridge_arrivals (id), -- the GNOT going back to Gno instead
  error        text,
  created_at   timestamptz not null default now(),
  checked_at   timestamptz not null default now(),
  done_at      timestamptz
);
create index gno_swaps_address on gno_swaps (address, created_at desc);
create index gno_swaps_open on gno_swaps (checked_at) where status = 'swapping';
