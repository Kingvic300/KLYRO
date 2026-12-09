-- Recipients on the networks Klyro now reads (src/gateway/chains.ts): watch-only, Klyro cannot send there.
alter table contacts drop constraint contacts_chain_check;
alter table contacts add constraint contacts_chain_check
  check (chain in ('solana', 'stellar', 'ethereum', 'base', 'starknet', 'sui', 'bitcoin', 'bnb', 'tron', 'arbitrum', 'polygon', 'optimism', 'avalanche', 'aptos'));
