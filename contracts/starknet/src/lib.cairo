//! Klyro passkey account for Starknet.
//!
//! The owner is a WebAuthn passkey (P-256), checked with Starknet's secp256r1 syscall. Anyone may
//! submit `execute_signed` and pay its fee (Klyro's relayer does), but the calls only run when
//! the passkey signed exactly them: the challenge is a Poseidon hash of the chain, this account,
//! its nonce, an expiry and every call. The account enforces, for every call it makes:
//! * an emergency lock (only the account's own settings can be changed while locked);
//! * daily limits per token on `transfer`;
//! * no approvals of a limited token, and no unlimited approvals at all.

pub mod webauthn;
pub mod mock_token;

#[derive(Drop, Serde, Clone)]
pub struct WebAuthnSignature {
    pub authenticator_data: ByteArray,
    pub client_data_json: ByteArray,
    pub r: u256,
    pub s: u256,
}

#[starknet::interface]
pub trait IKlyroAccount<T> {
    fn execute_signed(ref self: T, calls: Array<starknet::account::Call>, nonce: felt252, expires_at: u64, signature: WebAuthnSignature) -> Array<Span<felt252>>;
    /// The Poseidon hash the passkey signs for these calls (also computed off-chain).
    fn signing_hash(self: @T, calls: Array<starknet::account::Call>, nonce: felt252, expires_at: u64) -> felt252;
    // Settings: only through execute_signed (a call from the account to itself).
    fn set_limit(ref self: T, token: starknet::ContractAddress, daily: u256);
    fn remove_limit(ref self: T, token: starknet::ContractAddress);
    fn lock(ref self: T);
    fn unlock(ref self: T);
    fn set_passkey(ref self: T, x: u256, y: u256);
    // Views
    fn get_nonce(self: @T) -> felt252;
    fn get_passkey(self: @T) -> (u256, u256);
    fn is_locked(self: @T) -> bool;
    fn get_limit(self: @T, token: starknet::ContractAddress) -> u256;
    fn spent_today(self: @T, token: starknet::ContractAddress) -> u256;
}

#[starknet::contract]
pub mod KlyroAccount {
    use core::num::traits::Zero;
    use core::poseidon::poseidon_hash_span;
    use starknet::account::Call;
    use starknet::storage::{Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::syscalls::call_contract_syscall;
    use starknet::{ContractAddress, SyscallResultTrait, get_block_timestamp, get_caller_address, get_contract_address, get_tx_info};
    use super::WebAuthnSignature;
    use super::webauthn::verify;

    const DOMAIN: felt252 = 'KLYRO_SN_V1';
    const DAY: u64 = 86400;
    // selector!("transfer"), selector!("approve"), selector!("increase_allowance") and camelCase variants.
    const TRANSFER: felt252 = selector!("transfer");
    const APPROVE: felt252 = selector!("approve");
    const INCREASE: felt252 = selector!("increase_allowance");
    const INCREASE_CAMEL: felt252 = selector!("increaseAllowance");

    #[storage]
    struct Storage {
        pk_x: u256,
        pk_y: u256,
        rp_id_hash: u256,
        nonce: felt252,
        locked: bool,
        limit: Map<ContractAddress, u256>,
        spent_day: Map<ContractAddress, u64>,
        spent: Map<ContractAddress, u256>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        Executed: Executed,
        Changed: Changed,
    }
    #[derive(Drop, starknet::Event)]
    pub struct Executed {
        #[key]
        pub nonce: felt252,
        pub calls: u32,
    }
    #[derive(Drop, starknet::Event)]
    pub struct Changed {
        #[key]
        pub what: felt252,
    }

    pub mod Errors {
        pub const BAD_NONCE: felt252 = 'klyro: bad nonce';
        pub const EXPIRED: felt252 = 'klyro: expired';
        pub const BAD_SIGNATURE: felt252 = 'klyro: bad signature';
        pub const LOCKED: felt252 = 'klyro: locked';
        pub const DAILY_LIMIT: felt252 = 'klyro: daily limit';
        pub const APPROVE_LIMITED: felt252 = 'klyro: approve limited token';
        pub const UNLIMITED: felt252 = 'klyro: unlimited approval';
        pub const ONLY_SELF: felt252 = 'klyro: only the account';
        pub const NO_CALLS: felt252 = 'klyro: no calls';
    }

    #[constructor]
    fn constructor(ref self: ContractState, pk_x: u256, pk_y: u256, rp_id_hash: u256) {
        self.pk_x.write(pk_x);
        self.pk_y.write(pk_y);
        self.rp_id_hash.write(rp_id_hash);
    }

    fn only_self(self: @ContractState) {
        assert(get_caller_address() == get_contract_address(), Errors::ONLY_SELF);
    }

    fn hash_calls(calls: Span<Call>) -> felt252 {
        let mut hashes: Array<felt252> = array![];
        for c in calls {
            let to: felt252 = (*c.to).into();
            hashes.append(poseidon_hash_span(array![to, *c.selector, poseidon_hash_span(*c.calldata)].span()));
        };
        poseidon_hash_span(hashes.span())
    }

    fn signing_hash(self: @ContractState, calls: Span<Call>, nonce: felt252, expires_at: u64) -> felt252 {
        let me: felt252 = get_contract_address().into();
        poseidon_hash_span(array![DOMAIN, get_tx_info().chain_id, me, nonce, expires_at.into(), hash_calls(calls)].span())
    }

    /// Lock, limits and approvals, for one outgoing call.
    fn guard(ref self: ContractState, c: @Call) {
        let me = get_contract_address();
        if *c.to == me {
            return; // the account's own settings: always allowed, so the owner can unlock
        }
        assert(!self.locked.read(), Errors::LOCKED);
        let sel = *c.selector;
        let limit = self.limit.read(*c.to);
        let data = *c.calldata;
        if sel == APPROVE || sel == INCREASE || sel == INCREASE_CAMEL {
            assert(limit.is_zero(), Errors::APPROVE_LIMITED);
            // (spender, amount.low, amount.high): anything with a high word is unlimited in practice.
            if data.len() >= 3 {
                assert((*data.at(2)).is_zero(), Errors::UNLIMITED);
            }
        }
        if sel == TRANSFER && !limit.is_zero() && data.len() >= 3 {
            let amount = u256 { low: (*data.at(1)).try_into().unwrap(), high: (*data.at(2)).try_into().unwrap() };
            let day = get_block_timestamp() / DAY;
            let spent = if self.spent_day.read(*c.to) == day { self.spent.read(*c.to) } else { 0 };
            let total = spent + amount;
            assert(total <= limit, Errors::DAILY_LIMIT);
            self.spent_day.write(*c.to, day);
            self.spent.write(*c.to, total);
        }
    }

    #[abi(embed_v0)]
    impl KlyroAccountImpl of super::IKlyroAccount<ContractState> {
        fn execute_signed(ref self: ContractState, calls: Array<Call>, nonce: felt252, expires_at: u64, signature: WebAuthnSignature) -> Array<Span<felt252>> {
            assert(calls.len() > 0, Errors::NO_CALLS);
            assert(nonce == self.nonce.read(), Errors::BAD_NONCE);
            assert(get_block_timestamp() <= expires_at, Errors::EXPIRED);
            let h = signing_hash(@self, calls.span(), nonce, expires_at);
            let ok = verify(h.into(), @signature, self.pk_x.read(), self.pk_y.read(), self.rp_id_hash.read());
            assert(ok, Errors::BAD_SIGNATURE);
            self.nonce.write(nonce + 1);
            let mut out: Array<Span<felt252>> = array![];
            for c in calls.span() {
                guard(ref self, c);
                out.append(call_contract_syscall(*c.to, *c.selector, *c.calldata).unwrap_syscall());
            };
            self.emit(Executed { nonce, calls: calls.len() });
            out
        }

        fn signing_hash(self: @ContractState, calls: Array<Call>, nonce: felt252, expires_at: u64) -> felt252 {
            signing_hash(self, calls.span(), nonce, expires_at)
        }

        fn set_limit(ref self: ContractState, token: ContractAddress, daily: u256) {
            only_self(@self);
            assert(!daily.is_zero(), 'klyro: limit must be > 0');
            self.limit.write(token, daily);
            self.emit(Changed { what: 'limit_set' });
        }
        fn remove_limit(ref self: ContractState, token: ContractAddress) {
            only_self(@self);
            self.limit.write(token, 0);
            self.emit(Changed { what: 'limit_removed' });
        }
        fn lock(ref self: ContractState) {
            only_self(@self);
            self.locked.write(true);
            self.emit(Changed { what: 'locked' });
        }
        fn unlock(ref self: ContractState) {
            only_self(@self);
            self.locked.write(false);
            self.emit(Changed { what: 'unlocked' });
        }
        fn set_passkey(ref self: ContractState, x: u256, y: u256) {
            only_self(@self);
            self.pk_x.write(x);
            self.pk_y.write(y);
            self.emit(Changed { what: 'passkey_set' });
        }

        fn get_nonce(self: @ContractState) -> felt252 {
            self.nonce.read()
        }
        fn get_passkey(self: @ContractState) -> (u256, u256) {
            (self.pk_x.read(), self.pk_y.read())
        }
        fn is_locked(self: @ContractState) -> bool {
            self.locked.read()
        }
        fn get_limit(self: @ContractState, token: ContractAddress) -> u256 {
            self.limit.read(token)
        }
        fn spent_today(self: @ContractState, token: ContractAddress) -> u256 {
            if self.spent_day.read(token) == get_block_timestamp() / DAY { self.spent.read(token) } else { 0 }
        }
    }
}
