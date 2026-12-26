-- One-approval swaps of USDC into an EVM network's own coin (src/service/cctp/swap.ts): the burn mints to Klyro's relayer
-- (`recipient`), which swaps it and pays `swap_to`, or sends the USDC back to Stellar when the swap can't be made.
-- Only additions. Without `swap_to` a transfer is what it always was: USDC minted straight to `recipient`.
alter table cctp_transfers add column if not exists swap_to text check (swap_to ~ '^0x[0-9a-f]{40}$');
alter table cctp_transfers add column if not exists swap_asset text;
-- The least of the coin the person agreed to, in its smallest unit.
alter table cctp_transfers add column if not exists swap_min text;
alter table cctp_transfers add column if not exists swap_state text check (swap_state in ('swapping', 'returning', 'coming_back', 'refunding', 'swapped', 'returned'));
alter table cctp_transfers add column if not exists swap_until timestamptz;
alter table cctp_transfers add column if not exists swap_tx text;
alter table cctp_transfers add column if not exists swap_out text;
alter table cctp_transfers add column if not exists return_tx text;
-- The relayer's transaction in flight, saved before it is sent: { hash, raw, nonce, at }.
alter table cctp_transfers add column if not exists evm_pending jsonb;
