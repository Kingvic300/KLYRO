-- Klyro's flat fee on cross-chain receipts (CROSS_CHAIN_FLAT_FEE_USDC), fixed at quote time, in 7-decimal USDC units.
alter table bridge_in_orders add column flat_fee_units text not null default '0';
