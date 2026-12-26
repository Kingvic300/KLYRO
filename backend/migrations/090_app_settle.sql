-- Connect naira orders delivered on another network: when the app was told its order is finished, so it is told exactly once.
alter table onramp_orders add column if not exists app_final_at timestamptz;
create index if not exists onramp_orders_app_settling on onramp_orders (updated_at) where app_id is not null and dest_asset is not null and app_final_at is null;
