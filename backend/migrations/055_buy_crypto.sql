-- Buying any token with naira (docs: service/stellar/buy.ts). Linq settles only on Stellar (USDC or
-- XLM), so a purchase of another token is a naira order whose USDC Klyro bridges with NEAR Intents
-- to the buyer's own Klyro account on the chosen chain, instead of forwarding it on Stellar.
alter table onramp_orders add column dest_asset text;           -- NEAR Intents asset ID; null = USDC on Stellar
alter table onramp_orders add column dest_chain text;           -- NEAR Intents chain ID (sui, starknet, ...)
alter table onramp_orders add column dest_symbol text;
alter table onramp_orders add column dest_decimals int;
alter table onramp_orders add column dest_token text;           -- the token's type or contract there, for checking arrival
alter table onramp_orders add column dest_recipient text;       -- the buyer's Klyro account on dest_chain
alter table onramp_orders add column bridge_id text references bridge_orders (id);

-- Set once the destination chain itself confirms the bridge's delivery to the recipient.
alter table bridge_orders add column dest_verified_at timestamptz;
