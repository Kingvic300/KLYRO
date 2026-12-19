-- A receive address with no set amount: the bridge takes any deposit above its minimum (1Click FLEX_INPUT).
-- amount_in then holds that minimum, and the credit is still what Stellar shows arrived.
alter table bridge_in_orders add column flexible boolean not null default false;
