-- A bridge can now be paid from the wallet's Solana account. Ethereum, Arbitrum and Optimism were missing here though the server
-- offers them once they are switched on: their first bridge would have been refused.
alter table bridge_orders drop constraint if exists bridge_orders_origin_chain_check;
alter table bridge_orders add constraint bridge_orders_origin_chain_check check (origin_chain in ('stellar', 'sui', 'starknet', 'base', 'monad', 'ethereum', 'arbitrum', 'optimism', 'sol'));
