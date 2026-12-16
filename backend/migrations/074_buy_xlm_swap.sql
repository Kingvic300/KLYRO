-- An XLM purchase: what the swap paid out and its hash, kept so a failed XLM send can be retried without swapping again.
alter table onramp_orders add column if not exists swap_out text;
alter table onramp_orders add column if not exists swap_tx text;
