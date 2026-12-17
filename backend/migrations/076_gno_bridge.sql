-- GNOT a person sent from their own Gno wallet to a Solana address over Gno's official bridge (bridge.gno.world).
-- Klyro never holds these funds: it follows the send on Gno and the delivery record on Solana.
create table gno_bridge_transfers (
  id          text primary key,
  address     text not null,                 -- the Klyro (Stellar) account it is listed under
  gno_tx      text not null,                 -- base64 transaction hash on Gno
  status      text not null default 'sending' check (status in ('sending', 'bridging', 'arrived', 'failed')),
  message_id  text,                          -- the bridge's id, read from the Gno transaction
  recipient   text,                          -- Solana address
  amount      text,                          -- ugnot that arrives
  fee         text,                          -- ugnot the bridge kept
  error       text,
  created_at  timestamptz not null default now(),
  checked_at  timestamptz not null default now(),
  arrived_at  timestamptz,
  unique (address, gno_tx)
);
create index gno_bridge_open on gno_bridge_transfers (checked_at) where status in ('sending', 'bridging');
