-- Monad became a CCTP destination (src/gateway/base.ts EVM_CCTP) without being allowed here, so its transfers could not be recorded.
alter table cctp_transfers drop constraint cctp_transfers_to_chain_check;
alter table cctp_transfers add constraint cctp_transfers_to_chain_check check (to_chain in ('ethereum', 'avalanche', 'optimism', 'arbitrum', 'base', 'polygon', 'unichain', 'linea', 'sonic', 'monad'));
