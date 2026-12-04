-- Network fees a wallet owes Klyro for transactions that could not carry a USDC fee themselves:
-- settings changes, swaps, approvals and wallet-PIN or recurring payments past the free ones.
-- The next payment the wallet signs adds them to its fee transfer, and the total drops by
-- what that payment carried.
create table stellar_fees_owed (
  address     text primary key,
  usdc        numeric(20, 7) not null default 0 check (usdc >= 0),
  updated_at  timestamptz not null default now()
);
