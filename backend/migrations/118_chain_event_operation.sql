-- A send handed to an outside bundler (EVM_USER_GAS_NETWORKS) is known by its operation until the transaction that carried it is found.
alter table chain_events add column if not exists op_hash text;
