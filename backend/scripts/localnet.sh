#!/usr/bin/env bash
# Klyro local development stack, isolated from other projects on this machine:
# validator RPC 8929 (faucet 9929, pubsub 8930, gossip 8935, ports 8940-8970), Redis 6391, ledger in backend/.localnet/.
# Builds the program for the localnet chain domain, deploys it, funds the dev paymaster. Development only.
set -euo pipefail
cd "$(dirname "$0")/.."
RPC=http://127.0.0.1:8929
mkdir -p .keys .localnet/ledger .localnet/redis
[ -f .keys/localnet-deployer.json ] || solana-keygen new --no-bip39-passphrase -s -o .keys/localnet-deployer.json >/dev/null
[ -f .keys/paymaster-devnet.json ] || solana-keygen new --no-bip39-passphrase -s -o .keys/paymaster-devnet.json >/dev/null
redis-cli -p 6391 ping >/dev/null 2>&1 || redis-server --daemonize yes --port 6391 --bind 127.0.0.1 --dir "$PWD/.localnet/redis" --save "" --appendonly no --logfile "$PWD/.localnet/redis/redis.log"
if ! solana -u $RPC cluster-version >/dev/null 2>&1; then
  (solana-test-validator --reset --quiet --ledger "$PWD/.localnet/ledger" --rpc-port 8929 --faucet-port 9929 --gossip-port 8935 --dynamic-port-range 8940-8970 >/dev/null 2>&1 &)
  for i in $(seq 60); do solana -u $RPC cluster-version >/dev/null 2>&1 && break; sleep 1; done
fi
solana -u $RPC airdrop 50 -k .keys/localnet-deployer.json >/dev/null
solana -u $RPC airdrop 20 "$(solana-keygen pubkey .keys/paymaster-devnet.json)" >/dev/null
(cd ../contracts && cargo build-sbf --manifest-path programs/klyro/Cargo.toml --features localnet)
solana program deploy -u $RPC -k .keys/localnet-deployer.json --program-id ../contracts/target/deploy/klyro-keypair.json ../contracts/target/deploy/klyro.so
echo "rpc: $RPC  redis: redis://127.0.0.1:6391  paymaster: $(solana-keygen pubkey .keys/paymaster-devnet.json)"
