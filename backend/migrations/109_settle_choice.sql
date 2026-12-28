-- A naira order from an app now says who gets the USDC: an address, or the app itself (docs/CONNECT_NAIRA.md).

-- Apps made before this keep working without it, with a warning. Every app made from now on must choose.
alter table dev_apps add column settle_required boolean not null default false;
alter table dev_apps alter column settle_required set default true;

-- 'address': the one the app gave. 'app': the app said the money is its own. 'app_instead': the address could not be paid, so the
-- app got it. Null: the app did not say, so it was paid.
alter table onramp_orders add column settle_choice text check (settle_choice in ('address', 'app', 'app_instead'));
update onramp_orders set settle_choice = 'address' where app_id is not null and dest_asset is not null;
