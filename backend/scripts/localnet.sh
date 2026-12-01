#!/usr/bin/env bash
# Klyro local development stack, isolated from other projects on this machine:
# validator RPC 8929 (faucet 9929, pubsub 8930, gossip 8935, ports 8940-8970), Redis 6391, ledger in backend/.localnet/.
# Builds the program for the localnet chain domain, loads it into the validator, funds the dev paymaster. Development only.
set -euo pipefail
cd "$(dirname "$0")/.."
RPC=http://127.0.0.1:8929
mkdir -p .keys .localnet/ledger .localnet/redis
[ -f .keys/localnet-deployer.json ] || solana-keygen new --no-bip39-passphrase -s -o .keys/localnet-deployer.json >/dev/null
[ -f .keys/paymaster-devnet.json ] || solana-keygen new --no-bip39-passphrase -s -o .keys/paymaster-devnet.json >/dev/null
redis-cli -p 6391 ping >/dev/null 2>&1 || redis-server --daemonize yes --port 6391 --bind 127.0.0.1 --dir "$PWD/.localnet/redis" --save "" --appendonly no --logfile "$PWD/.localnet/redis/redis.log"
PROGRAM_ID=FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b
SO=../contracts/target/deploy/klyro.so
PROGRAM_KEYPAIR=../contracts/target/deploy/klyro-keypair.json
# Some rustup versions print `toolchain list -v` with tab-separated paths, which cargo-build-sbf cannot
# parse ("invalid toolchain name"). On failure, retry with the platform-tools rustc passed directly.
build_program() {
  local args=(build-sbf --manifest-path programs/klyro/Cargo.toml --features localnet)
  (cd ../contracts && cargo "${args[@]}") && return
  local v bin
  v=$(cargo-build-sbf --version | sed -n 's/.*platform-tools \(v[0-9.]*\).*/\1/p')
  bin="$HOME/.cache/solana/$v/platform-tools/rust/bin"
  [ -n "$v" ] && [ -x "$bin/rustc" ] || return 1
  echo "cargo build-sbf failed; retrying with --no-rustup-override and the platform-tools rustc" >&2
  (cd ../contracts && PATH="$bin:$PATH" RUSTC="$bin/rustc" cargo "${args[@]}" --no-rustup-override)
}
build_program
if ! solana -u $RPC cluster-version >/dev/null 2>&1; then
  # A fresh validator gets the program from genesis at PROGRAM_ID: no program keypair needed.
  # The deployer is its upgrade authority, so later redeploys work.
  (solana-test-validator --reset --quiet --ledger "$PWD/.localnet/ledger" --rpc-port 8929 --faucet-port 9929 --gossip-port 8935 --dynamic-port-range 8940-8970 \
    --upgradeable-program $PROGRAM_ID $SO "$(solana-keygen pubkey .keys/localnet-deployer.json)" >/dev/null 2>&1 &)
  for i in $(seq 60); do solana -u $RPC cluster-version >/dev/null 2>&1 && break; sleep 1; done
elif [ -f $PROGRAM_KEYPAIR ]; then
  solana program deploy -u $RPC -k .keys/localnet-deployer.json --program-id $PROGRAM_KEYPAIR $SO
else
  echo "The validator is already running and $PROGRAM_KEYPAIR is missing: stop the validator and rerun to preload the program." >&2
  exit 1
fi
solana -u $RPC airdrop 50 -k .keys/localnet-deployer.json >/dev/null
solana -u $RPC airdrop 20 "$(solana-keygen pubkey .keys/paymaster-devnet.json)" >/dev/null
echo "rpc: $RPC  redis: redis://127.0.0.1:6391  paymaster: $(solana-keygen pubkey .keys/paymaster-devnet.json)"
