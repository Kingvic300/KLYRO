-- Bridging out of the wallet's Sui and Starknet accounts too, not only Stellar. Those pay 1Click's
-- deposit address straight from the wallet's own account there, and a refund goes back to that
-- account (origin_address): Klyro pays nothing back from Stellar for them.
alter table bridge_orders add column if not exists origin_chain text not null default 'stellar' check (origin_chain in ('stellar', 'sui', 'starknet'));
alter table bridge_orders add column if not exists origin_address text;
alter table bridge_orders add column if not exists origin_decimals integer not null default 7;
alter table bridge_orders drop constraint if exists bridge_orders_asset_check;
alter table bridge_orders add constraint bridge_orders_asset_check check (asset in ('XLM', 'USDC', 'SUI', 'STRK', 'ETH'));
