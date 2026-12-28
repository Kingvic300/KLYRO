-- Cashing out any coin on any network Klyro can swap from: the coin becomes USDC through a receiving order, and that USDC pays the
-- bank payout instead of being credited. The naira is priced when the USDC arrives; until then the amounts are estimates.
alter table cashout_orders add column if not exists bridge_in_id text references bridge_in_orders (id);
alter table cashout_orders add column if not exists from_chain text;
alter table cashout_orders add column if not exists from_asset text;
alter table cashout_orders add column if not exists from_amount text;
alter table cashout_orders add column if not exists from_refund_to text;
-- The coin was seen, and is being swapped.
alter table cashout_orders add column if not exists converting_at timestamptz;
-- The USDC is with Klyro and the naira is priced: ready to pay out.
alter table cashout_orders add column if not exists funded_at timestamptz;
create unique index if not exists cashout_orders_bridge_in on cashout_orders (bridge_in_id) where bridge_in_id is not null;
-- This receiving order pays for a cash-out, not into a balance.
alter table bridge_in_orders add column if not exists for_cashout boolean not null default false;
