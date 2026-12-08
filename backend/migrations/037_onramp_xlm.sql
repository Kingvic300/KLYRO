-- Naira purchases can now buy native XLM as well as USDC. The amount_usdc, fee_usdc and
-- deliver_usdc columns hold amounts of `asset`, and rate is naira per one unit of it.
alter table onramp_orders add column asset text not null default 'USDC' check (asset in ('USDC', 'XLM'));
