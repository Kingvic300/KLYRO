-- A send to another network can be paid in MON from the wallet's Monad account (ETH from Base was already allowed).
alter table bridge_orders drop constraint if exists bridge_orders_asset_check;
alter table bridge_orders add constraint bridge_orders_asset_check check (asset in ('XLM', 'USDC', 'SUI', 'STRK', 'ETH', 'MON'));
