-- Buying and selling GNOT with Klyro itself. USDC units have 7 decimals, ugnot 6.
create table gno_desk_orders (
  id          text primary key,
  address     text not null,
  side        text not null check (side in ('buy', 'sell')),
  gno_address text not null,
  usdc_units  bigint not null check (usdc_units > 0),
  ugnot       bigint not null check (ugnot > 0),
  price_usd   text not null,
  -- buy:  awaiting → paid → sending → done, or refunding → refunded
  -- sell: awaiting → confirming → received → done, or returning → sending → returned
  status      text not null default 'awaiting' check (status in ('awaiting', 'confirming', 'paid', 'received', 'sending', 'refunding', 'returning', 'done', 'refunded', 'returned', 'cancelled', 'expired', 'failed', 'attention')),
  request_id  text unique references payment_requests (id),
  paid_by     text,
  deposit_tx  text,
  -- The GNOT Klyro sends, signed and saved before it is broadcast: the same bytes can be sent again, never a second payment.
  gno_tx      text,
  gno_raw     text,
  gno_seq     bigint,
  signed_at   timestamptz,
  stellar_tx  text,
  error       text,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index gno_desk_by_address on gno_desk_orders (address, created_at desc);
create index gno_desk_open on gno_desk_orders (updated_at) where status in ('awaiting', 'confirming', 'paid', 'received', 'sending', 'refunding', 'returning');

-- GNOT coming from a Solana wallet over Gno's bridge. `record` is the account the bridge's mailbox writes on Solana.
create table gno_bridge_arrivals (
  id          text primary key,
  address     text not null,
  sender      text not null,
  recipient   text not null,
  ugnot       bigint not null check (ugnot > 0),
  record      text not null unique,
  last_height bigint not null,
  status      text not null default 'signing' check (status in ('signing', 'bridging', 'arrived', 'expired', 'attention')),
  message_id  text,
  error       text,
  created_at  timestamptz not null default now(),
  checked_at  timestamptz not null default now(),
  arrived_at  timestamptz
);
create index gno_bridge_arrivals_by_address on gno_bridge_arrivals (address, created_at desc);
create index gno_bridge_arrivals_open on gno_bridge_arrivals (checked_at) where status in ('signing', 'bridging');
