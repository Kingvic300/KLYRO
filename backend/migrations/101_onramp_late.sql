-- When Klyro last asked Linq about a naira purchase that expired unpaid: a bank transfer can land after that (service/stellar/onramp.ts).
alter table onramp_orders add column if not exists late_checked_at timestamptz;
