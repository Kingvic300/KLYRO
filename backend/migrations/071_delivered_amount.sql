-- What a purchase that has no bridge order (XLM on Stellar) actually delivered, in whole units, so the app can show it.
alter table onramp_orders add column if not exists delivered_amount text;
