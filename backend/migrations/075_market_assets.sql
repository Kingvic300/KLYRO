-- One registry of the assets Klyro prices, keyed by network and address, never by ticker.
-- Rows are filled from the token tables the app already uses (see src/market-data/registry.ts); nothing here sets a price.
create table market_assets (
  id                    text primary key,            -- '{network}:{address}', or '{network}:native'
  network               text not null,               -- Klyro's own network id
  address               text not null,               -- token address, or 'native' for the chain's own coin
  name                  text not null,
  symbol                text not null,
  decimals              int  not null check (decimals between 0 and 36),
  is_native             boolean not null default false,
  kind                  text not null default 'token' check (kind in ('native', 'stablecoin', 'wrapped', 'bridged', 'token')),
  coingecko_id          text,                        -- only where the coin is that exact asset (set by hand, never matched by symbol)
  geckoterminal_network text,                        -- GeckoTerminal's id for the network, null where it has none
  issuer                text,
  logo_uri              text,
  verification          text not null default 'unverified' check (verification in ('verified', 'unverified', 'unsupported')),
  providers             jsonb not null default '{}'::jsonb,
  synced_at             timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (network, address)
);
create index market_assets_symbol on market_assets (lower(symbol));
create index market_assets_coingecko on market_assets (coingecko_id) where coingecko_id is not null;
create index market_assets_network on market_assets (network, verification);
