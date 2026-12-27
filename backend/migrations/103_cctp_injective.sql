-- Injective is a CCTP destination now (src/gateway/base.ts EVM_CCTP): allow its transfers to be recorded.
alter table cctp_transfers drop constraint cctp_transfers_to_chain_check;
alter table cctp_transfers add constraint cctp_transfers_to_chain_check check (to_chain in ('ethereum', 'avalanche', 'optimism', 'arbitrum', 'base', 'polygon', 'unichain', 'linea', 'sonic', 'monad', 'injective'));
