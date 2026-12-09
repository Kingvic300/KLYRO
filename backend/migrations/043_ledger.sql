-- The ledger: an append-only, double-entry record of every naira money movement (buying USDC
-- with naira, cashing out to a bank, bills). Each journal is one step of one order ("the user paid",
-- "Klyro forwarded to Linq", "the bank was paid") and its postings sum to zero per currency.
-- Journals are derived from the orders by the ledger worker; triggers on the order tables queue
-- every changed order, so no code path can move an order without the ledger hearing of it.

create table ledger_journals (
  id          bigserial primary key,
  -- '<source>:<order id>:<step>': one journal per step, ever. Posting twice is a no-op.
  key         text not null unique,
  source      text not null check (source in ('cashout', 'onramp', 'bill')),
  source_id   text not null,
  step        text not null,
  tx_hash     text,
  memo        text not null,
  created_at  timestamptz not null default now()
);
create index ledger_journals_by_source on ledger_journals (source, source_id);

create table ledger_postings (
  id          bigserial primary key,
  journal_id  bigint not null references ledger_journals (id),
  -- user:<address>, klyro:settlement, klyro:fees, linq:offramp, fx:linq, bank:external, bills:provider, expense:linq
  account     text not null,
  currency    text not null check (currency in ('USDC', 'XLM', 'NGN')),
  amount      numeric(38, 7) not null check (amount <> 0)
);
create index ledger_postings_by_journal on ledger_postings (journal_id);
create index ledger_postings_by_account on ledger_postings (account, currency);

-- Nothing is ever changed or removed: a mistake is corrected by a new journal.
create function ledger_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'the ledger is append-only';
end $$;
create trigger ledger_journals_no_change before update or delete on ledger_journals for each row execute function ledger_append_only();
create trigger ledger_postings_no_change before update or delete on ledger_postings for each row execute function ledger_append_only();

-- Every journal balances, per currency, when its transaction commits.
create function ledger_balanced() returns trigger language plpgsql as $$
declare off record;
begin
  select currency, sum(amount) as total into off from ledger_postings where journal_id = new.journal_id group by currency having sum(amount) <> 0 limit 1;
  if found then
    raise exception 'ledger journal % does not balance: % %', new.journal_id, off.total, off.currency;
  end if;
  return null;
end $$;
create constraint trigger ledger_postings_balanced after insert on ledger_postings deferrable initially deferred for each row execute function ledger_balanced();

-- Orders waiting to be posted. A row is queued again whenever its order changes.
create table ledger_outbox (
  source      text not null,
  source_id   text not null,
  queued_at   timestamptz not null default clock_timestamp(),
  attempts    integer not null default 0,
  last_error  text,
  primary key (source, source_id)
);

create function ledger_enqueue() returns trigger language plpgsql as $$
begin
  insert into ledger_outbox (source, source_id) values (tg_argv[0], new.id)
  on conflict (source, source_id) do update set queued_at = clock_timestamp(), attempts = 0, last_error = null;
  return null;
end $$;
create trigger cashout_orders_ledger after insert or update on cashout_orders for each row execute function ledger_enqueue('cashout');
create trigger onramp_orders_ledger after insert or update on onramp_orders for each row execute function ledger_enqueue('onramp');
create trigger bill_orders_ledger after insert or update on bill_orders for each row execute function ledger_enqueue('bill');

-- Every order that exists today is posted once by the worker (the backfill).
insert into ledger_outbox (source, source_id) select 'cashout', id from cashout_orders on conflict do nothing;
insert into ledger_outbox (source, source_id) select 'onramp', id from onramp_orders on conflict do nothing;
insert into ledger_outbox (source, source_id) select 'bill', id from bill_orders on conflict do nothing;
