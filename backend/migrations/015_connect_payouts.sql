-- Connect apps paying naira out to bank accounts (Linq offramp). The app sends the USDC itself.
alter table cashout_orders add column app_id text references dev_apps (id);
alter table cashout_orders add column app_customer_ref text;
alter table cashout_orders add column metadata jsonb;
alter table cashout_orders add column idempotency_key text;
create unique index cashout_orders_app_idem on cashout_orders (app_id, idempotency_key) where app_id is not null and idempotency_key is not null;
create index cashout_orders_by_app on cashout_orders (app_id, created_at desc) where app_id is not null;
