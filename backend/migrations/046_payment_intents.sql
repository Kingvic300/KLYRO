-- One record per payment, whatever moves the money: the shared record behind cash-outs, naira
-- purchases, bills and bridges (and, later, cross-chain transfers and batches). Each order table
-- keeps its own row and its own worker; a payment is projected from that row (src/service/payments),
-- so nothing that works today changes. The ledger keeps the money; this keeps the state.
--
-- Status (the same words everywhere):
--   created              nothing has moved yet: waiting for the user's deposit or bank transfer
--   processing           Klyro or the provider is working on it
--   source_confirmed     the first leg is final on its chain
--   awaiting_destination the money left the source and is on its way to the destination
--   completed            the LAST leg is confirmed (bank paid, tokens minted or delivered), never before
--   refunded / failed / expired
--   requires_attention   money may be stuck: a refund is due, a bridge is incomplete, or funds arrived
--                        for an order that failed without a refund. A person looks at it.
create table payment_intents (
  id           text primary key,
  source       text not null check (source in ('cashout', 'onramp', 'bill', 'bridge')),
  source_id    text not null,
  kind         text not null check (kind in ('cash_out', 'buy', 'bill', 'bridge')),
  address      text not null,
  app_id       text,
  status       text not null check (status in ('created', 'processing', 'source_confirmed', 'awaiting_destination', 'completed', 'refunded', 'failed', 'expired', 'requires_attention')),
  asset        text not null,
  amount       text not null,
  fiat_amount  text,
  from_network text not null,
  to_network   text not null,
  destination  text,
  error        text,
  created_at   timestamptz not null,
  updated_at   timestamptz not null default now(),
  completed_at timestamptz,
  unique (source, source_id)
);
create index payment_intents_by_account on payment_intents (address, created_at desc);
create index payment_intents_by_app on payment_intents (app_id, created_at desc) where app_id is not null;
create index payment_intents_attention on payment_intents (updated_at) where status = 'requires_attention';

-- Each step that moves money, with its own status: a chain transaction, a bank payout, a bank
-- collection, a bridge's destination transfer, a refund.
create table payment_legs (
  intent_id    text not null references payment_intents (id) on delete cascade,
  step         text not null,
  seq          integer not null,
  rail         text not null check (rail in ('chain', 'fiat', 'bridge', 'provider')),
  network      text not null,
  status       text not null check (status in ('pending', 'confirmed', 'failed', 'skipped')),
  tx_hash      text,
  provider_ref text,
  amount       text,
  asset        text,
  updated_at   timestamptz not null default now(),
  primary key (intent_id, step)
);

-- Every status change, in order. Never edited.
create table payment_events (
  id         bigserial primary key,
  intent_id  text not null references payment_intents (id) on delete cascade,
  from_status text,
  to_status  text not null,
  note       text,
  at         timestamptz not null default clock_timestamp()
);
create index payment_events_by_intent on payment_events (intent_id, id);
create function payment_events_no_edit() returns trigger language plpgsql as $$
begin
  raise exception 'payment events are never edited';
end $$;
create trigger payment_events_no_update before update on payment_events for each row execute function payment_events_no_edit();

-- Orders queue themselves on every change; the worker projects them (the same pattern as the ledger).
create table payment_outbox (
  source    text not null,
  source_id text not null,
  queued_at timestamptz not null default clock_timestamp(),
  attempts  integer not null default 0,
  last_error text,
  primary key (source, source_id)
);
create function payment_enqueue() returns trigger language plpgsql as $$
begin
  insert into payment_outbox (source, source_id) values (tg_argv[0], new.id)
  on conflict (source, source_id) do update set queued_at = clock_timestamp(), attempts = 0, last_error = null;
  return null;
end $$;
create trigger cashout_orders_payment after insert or update on cashout_orders for each row execute function payment_enqueue('cashout');
create trigger onramp_orders_payment after insert or update on onramp_orders for each row execute function payment_enqueue('onramp');
create trigger bill_orders_payment after insert or update on bill_orders for each row execute function payment_enqueue('bill');
create trigger bridge_orders_payment after insert or update on bridge_orders for each row execute function payment_enqueue('bridge');
insert into payment_outbox (source, source_id) select 'cashout', id from cashout_orders on conflict do nothing;
insert into payment_outbox (source, source_id) select 'onramp', id from onramp_orders on conflict do nothing;
insert into payment_outbox (source, source_id) select 'bill', id from bill_orders on conflict do nothing;
insert into payment_outbox (source, source_id) select 'bridge', id from bridge_orders on conflict do nothing;

-- Idempotency-Key for developer API writes: the first response is stored and replayed for the same
-- key and body; the same key with another body is refused. Kept 24 hours.
create table idempotency_keys (
  scope        text not null,
  key          text not null,
  request_hash text not null,
  status       text not null check (status in ('running', 'done')),
  http_status  integer,
  response     jsonb,
  created_at   timestamptz not null default now(),
  primary key (scope, key)
);
create index idempotency_keys_age on idempotency_keys (created_at);
