-- Coins from another network can pay someone else's Stellar address: `pay_to` gets the USDC instead of the wallet that sent the coins.
-- `paid_back`: that address could no longer take USDC when it landed, so it went to the wallet's own balance.
alter table bridge_in_orders add column if not exists pay_to text;
alter table bridge_in_orders add column if not exists paid_back boolean not null default false;
create index if not exists bridge_in_pay_to on bridge_in_orders (pay_to) where pay_to is not null;
