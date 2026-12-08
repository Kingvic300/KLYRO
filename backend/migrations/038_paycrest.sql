-- Naira rails move from Linq to Paycrest, which settles in USDC on Base. USDC crosses between
-- Stellar and Base with Circle CCTP. Linq's columns stay for past orders.

-- What Paycrest needs on every purchase: the buyer's legal name (the name the bank holds for
-- their refund account), date of birth, and a BVN or NIN. Sealed with AES-256-GCM; only the ID's
-- type, last four digits and a keyed hash (one ID, one wallet) are readable.
create table naira_profiles (
  address       text primary key,
  full_name     text not null,
  id_type       text not null check (id_type in ('BVN', 'NIN')),
  id_last4      text not null,
  id_hash       text not null unique,
  refund_bank   text not null,
  refund_last4  text not null,
  sealed        text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

alter table onramp_orders
  add column paycrest_order_id text unique,
  add column paycrest_status   text,
  -- The settlement wallet's burn on Base towards the account (CCTP), then the mint on Stellar is delivered_tx.
  add column bridge_tx         text;

alter table cashout_orders
  add column paycrest_order_id text unique,
  add column paycrest_status   text,
  -- The paymaster's burn on Stellar towards Base, the settlement wallet's receive on Base,
  -- and its USDC transfer to Paycrest.
  add column bridge_tx         text,
  add column base_mint_tx      text,
  add column base_send_tx      text,
  -- USDC (6 decimals as a decimal string) that reached the settlement wallet for this order.
  add column base_received_usdc text,
  -- A refund comes back from Paycrest on Base and returns to Stellar the same way.
  add column refund_bridge_tx  text;

-- Paycrest bank codes are institution codes such as GTBINGLA, not CBN sort codes.
