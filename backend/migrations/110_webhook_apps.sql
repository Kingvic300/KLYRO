-- Which app a webhook belongs to, so its developer can see it and send it again.
alter table webhook_deliveries add column app_id text references dev_apps (id) on delete set null;
update webhook_deliveries d set app_id = a.id from dev_apps a where a.webhook_secret = d.secret;
create index webhook_deliveries_by_app on webhook_deliveries (app_id, id desc);
-- When a cash-out was last looked at, so many open ones take turns.
alter table cashout_orders add column checked_at timestamptz;
