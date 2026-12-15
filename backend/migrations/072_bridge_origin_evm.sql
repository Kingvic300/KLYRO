-- A bridge can now be paid from the wallet's Base or Monad account too (the user sends USDC to the bridge's deposit address).
alter table bridge_orders drop constraint if exists bridge_orders_origin_chain_check;
alter table bridge_orders add constraint bridge_orders_origin_chain_check check (origin_chain in ('stellar', 'sui', 'starknet', 'base', 'monad'));
