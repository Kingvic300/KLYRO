//! Klyro account factory: deploys one Klyro smart account per passkey, at an address derived
//! from sha256(passkey || rpIdHash). Anyone may call `create` (a relayer pays the fees); the
//! account it creates is controlled only by that passkey and starts with no guardians, so
//! deploying it for someone else gains nothing.
#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, Address, Bytes, BytesN, ContractExecutable, Env};

#[contracttype]
enum Key {
    AccountWasm,
}

#[contract]
pub struct KlyroFactory;

fn salt(env: &Env, passkey: &BytesN<65>, rp_id_hash: &BytesN<32>) -> BytesN<32> {
    let mut b: Bytes = passkey.clone().into();
    b.append(&rp_id_hash.clone().into());
    env.crypto().sha256(&b).into()
}

#[contractimpl]
impl KlyroFactory {
    /// `account_wasm` is the hash of the uploaded klyro-account WASM.
    pub fn __constructor(env: Env, account_wasm: BytesN<32>) {
        env.storage().instance().set(&Key::AccountWasm, &account_wasm);
    }

    /// Deploys the account for `passkey`, or returns it if it already exists.
    pub fn create(env: Env, passkey: BytesN<65>, rp_id_hash: BytesN<32>) -> Address {
        let deployer = env.deployer().with_current_contract(salt(&env, &passkey, &rp_id_hash));
        let address = deployer.deployed_address();
        if address.exists() {
            return address;
        }
        let wasm: BytesN<32> = env.storage().instance().get(&Key::AccountWasm).unwrap();
        env.deployer().extend_ttl_for_contract_instance(env.current_contract_address(), 17_280 * 7, 17_280 * 30);
        deployer.deploy_contract(ContractExecutable::Wasm(wasm), (passkey, rp_id_hash))
    }

    /// The account address for `passkey`, deployed or not.
    pub fn address_of(env: Env, passkey: BytesN<65>, rp_id_hash: BytesN<32>) -> Address {
        env.deployer().with_current_contract(salt(&env, &passkey, &rp_id_hash)).deployed_address()
    }

    pub fn account_wasm(env: Env) -> BytesN<32> {
        env.storage().instance().get(&Key::AccountWasm).unwrap()
    }
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use soroban_sdk::Env;

    mod account {
        soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/klyro_account.wasm");
    }

    fn key(env: &Env, seed: u8) -> BytesN<65> {
        let mut k = [seed; 65];
        k[0] = 4;
        BytesN::from_array(env, &k)
    }

    #[test]
    fn deploys_one_account_per_passkey_at_a_predictable_address() {
        let env = Env::default();
        let wasm = env.deployer().upload_contract_wasm(account::WASM);
        let factory = env.register(KlyroFactory, (wasm.clone(),));
        let f = KlyroFactoryClient::new(&env, &factory);
        let rp = BytesN::from_array(&env, &[1u8; 32]);
        let predicted = f.address_of(&key(&env, 1), &rp);
        let created = f.create(&key(&env, 1), &rp);
        assert_eq!(created, predicted);
        assert_eq!(account::Client::new(&env, &created).passkeys().get(0).unwrap(), key(&env, 1));
        // Idempotent: creating again returns the same account.
        assert_eq!(f.create(&key(&env, 1), &rp), created);
        // Another passkey, or another relying party, gets another account.
        assert_ne!(f.create(&key(&env, 2), &rp), created);
        assert_ne!(f.address_of(&key(&env, 1), &BytesN::from_array(&env, &[2u8; 32])), created);
        assert_eq!(f.account_wasm(), wasm);
    }
}
