-- A swap on the EVM network itself (MON or ETH to USDC) whose USDC is burned to Stellar in the same operation: what was swapped.
alter table cctp_burns add column from_amount text;
alter table cctp_burns add column from_asset text;
