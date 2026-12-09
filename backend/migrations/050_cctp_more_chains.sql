-- CCTP to every EVM chain Stellar can burn to (src/gateway/base.ts EVM_CCTP), and the destination's
-- gas, quoted live and charged with Klyro's fee (included in `fee`; `network_fee` is that part).
alter table cctp_transfers drop constraint cctp_transfers_to_chain_check;
alter table cctp_transfers add constraint cctp_transfers_to_chain_check check (to_chain in ('ethereum', 'avalanche', 'optimism', 'arbitrum', 'base', 'polygon', 'unichain', 'linea', 'sonic'));
alter table cctp_transfers add column network_fee text not null default '0';
