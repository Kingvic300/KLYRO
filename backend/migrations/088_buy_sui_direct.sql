-- USDC on Sui bought with naira: Linq pays it on Sui, to an address made for that one order, and Klyro forwards it.
alter table onramp_orders add column if not exists settle_address text;   -- the order's own Sui address; null = Linq pays on Stellar
alter table onramp_orders add column if not exists settle_tx text;        -- the forward's digest, saved before it is sent
