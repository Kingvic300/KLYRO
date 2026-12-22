-- Klyro ID (name@klyro): the @username becomes one name people can be paid by on every network Klyro runs.
-- A standard name is free and never runs out ('infinity'); a premium one (short, or a listed word) is rented.
-- The addresses behind it stay where they are recorded today (chain_accounts, sui_accounts, btc_wallets, gno_wallets).
alter table stellar_usernames add column id uuid not null default gen_random_uuid();
alter table stellar_usernames add column tier text not null default 'standard' check (tier in ('standard', 'premium'));
alter table stellar_usernames add column status text not null default 'active' check (status in ('active', 'suspended'));
-- What a premium name renews at for a year, fixed when it was bought. Null: rented before this, at USERNAME_YEARLY_USDC.
alter table stellar_usernames add column renewal_usdc text;
-- The networks this name answers for. Names from before this only ever gave the Stellar address, so they still do
-- until their owner switches the others on.
alter table stellar_usernames add column networks text[] not null default '{stellar}';
create unique index stellar_usernames_id on stellar_usernames (id);
-- 0/o and 1/l look the same, and an underscore is easy to miss: two people may not hold names that differ only by those.
create index stellar_usernames_look on stellar_usernames (translate(name, '01_', 'ol'));

alter table username_orders add column yearly_usdc text;
alter table username_orders add column networks text[];
alter table username_orders drop constraint username_orders_status_check;
alter table username_orders add constraint username_orders_status_check check (status in ('awaiting_payment', 'granted', 'refunded', 'failed', 'cancelled'));

-- Two and three years were offered but refused here (029 allowed 12 months at most).
alter table username_orders drop constraint username_orders_months_check;
alter table username_orders add constraint username_orders_months_check check (months between 1 and 12 or months in (24, 36));

-- A name someone gave up or changed: nobody else may take it until `until`, so money meant for its last owner cannot
-- land with a stranger. `forwards`: it was changed, not given up, and still pays its last owner meanwhile.
create table username_holds (
  name        text primary key,
  address     text,
  forwards    boolean not null default false,
  until       timestamptz not null,
  created_at  timestamptz not null default now()
);
create index username_holds_address on username_holds (address);
create index username_holds_look on username_holds (translate(name, '01_', 'ol'));

-- Every change to a Klyro ID. Append-only.
create table username_events (
  id          bigserial primary key,
  address     text not null,
  name        text not null,
  action      text not null check (action in ('claimed', 'changed', 'bought', 'renewed', 'released', 'networks', 'suspended', 'restored')),
  detail      jsonb,
  by_staff    text,
  ip_hash     text,
  at          timestamptz not null default now()
);
create index username_events_address on username_events (address, at desc);
create index username_events_name on username_events (name, at desc);
create function username_events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'username events are append-only';
end $$;
create trigger username_events_no_change before update or delete on username_events for each row execute function username_events_append_only();

-- Names already rented: five letters or more and not a premium word are standard now, so they are free for good.
-- The rest stay rented at the price their owner has always paid.
update stellar_usernames set tier = 'premium', renewal_usdc = null
 where length(name) <= 4 or name in ('vault', 'money', 'crypto', 'queen', 'prince', 'princess', 'chief', 'boss', 'legend', 'alpha', 'omega', 'diamond', 'gold', 'golden', 'silver', 'cash', 'dollar', 'dollars', 'market', 'store', 'shop', 'trade', 'trader', 'invest', 'finance', 'capital', 'fund', 'funds', 'exchange', 'africa', 'nigeria', 'lagos', 'abuja', 'music', 'fashion', 'food', 'travel', 'hotel', 'games', 'sports', 'football', 'studio', 'agency', 'global', 'world', 'token', 'coin', 'bitcoiner', 'whale', 'rich', 'wealth', 'lucky', 'star', 'royal', 'empire', 'kingdom', 'titan', 'phoenix', 'dragon', 'tiger', 'lion', 'eagle');
update stellar_usernames set expires_at = 'infinity' where tier = 'standard' and expires_at + interval '7 days' > now();
