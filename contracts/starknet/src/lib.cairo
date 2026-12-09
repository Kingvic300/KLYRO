//! Klyro passkey account for Starknet: the same rules as the Stellar account (contracts/stellar).
//!
//! Owners are WebAuthn passkeys (P-256), checked with Starknet's secp256r1 syscall. Anyone may
//! submit `execute_signed` and pay its fee (Klyro's relayer does), but the calls only run when a
//! passkey on the account signed exactly them: the challenge is a Poseidon hash of the chain, this
//! account, its nonce, an expiry and every call. For every call the account makes, whoever signed:
//! * an emergency lock, by the owner or any guardian; only the owner's passkey unlocks;
//! * per-transfer and daily limits per token on `transfer`;
//! * an address allowlist for transfers and approvals;
//! * no approvals of a limited token, and no approval of 2^100 or more.
//! Session keys (Stark curve) can send one token, up to a cap, until an expiry, optionally to one
//! recipient. Guardians can move the account to a new passkey after a timelock the owner can cancel.

pub mod webauthn;
pub mod factory;
pub mod mock_token;

#[derive(Drop, Serde, Clone)]
pub struct WebAuthnSignature {
    /// The signing passkey: it must be one of the account's passkeys.
    pub x: u256,
    pub y: u256,
    pub authenticator_data: ByteArray,
    pub client_data_json: ByteArray,
    pub r: u256,
    pub s: u256,
}

#[derive(Drop, Serde, Copy, PartialEq, starknet::Store)]
pub struct Session {
    pub token: starknet::ContractAddress,
    pub limit: u256,
    pub spent: u256,
    pub expires_at: u64,
    /// Zero: any recipient.
    pub recipient: starknet::ContractAddress,
    pub epoch: u32,
    pub nonce: felt252,
}

#[derive(Drop, Serde, Copy, PartialEq)]
pub struct LockState {
    pub by: starknet::ContractAddress,
    pub at: u64,
}

#[derive(Drop, Serde, Clone, PartialEq)]
pub struct Recovery {
    pub active: bool,
    pub new_x: u256,
    pub new_y: u256,
    pub approvals: Array<starknet::ContractAddress>,
    /// Zero until the threshold is reached.
    pub executable_at: u64,
}

#[starknet::interface]
pub trait IKlyroAccount<T> {
    fn execute_signed(ref self: T, calls: Array<starknet::account::Call>, nonce: felt252, expires_at: u64, signature: WebAuthnSignature) -> Array<Span<felt252>>;
    /// A session key's transfer of its token. `expires_at` bounds this one signature.
    /// execute_signed, with one passkey assertion shared with the wallet's other accounts: the
    /// challenge is sha256('KLYRO_JOINT_V1' || hashes...), and hashes[index] must be this call's
    /// signing hash.
    fn execute_joint(ref self: T, calls: Array<starknet::account::Call>, nonce: felt252, expires_at: u64, signature: WebAuthnSignature, hashes: Array<u256>, index: u32) -> Array<Span<felt252>>;
    fn execute_session(ref self: T, key: felt252, recipient: starknet::ContractAddress, amount: u256, expires_at: u64, r: felt252, s: felt252);
    /// Runs the calls under the account's rules, then always fails with 'klyro: simulated' (so
    /// nothing it did is kept). For the relayer to dry-run an action before the passkey signs it.
    fn simulate(ref self: T, calls: Array<starknet::account::Call>);
    /// The Poseidon hash the passkey signs for these calls (also computed off-chain).
    fn signing_hash(self: @T, calls: Array<starknet::account::Call>, nonce: felt252, expires_at: u64) -> felt252;
    fn session_hash(self: @T, key: felt252, recipient: starknet::ContractAddress, amount: u256, expires_at: u64) -> felt252;
    // Settings: only through execute_signed (a call from the account to itself).
    fn set_limit(ref self: T, token: starknet::ContractAddress, per_tx: u256, daily: u256);
    fn remove_limit(ref self: T, token: starknet::ContractAddress);
    fn set_allowlist(ref self: T, on: bool);
    fn allow(ref self: T, address: starknet::ContractAddress);
    fn disallow(ref self: T, address: starknet::ContractAddress);
    fn lock(ref self: T);
    fn unlock(ref self: T);
    fn add_passkey(ref self: T, x: u256, y: u256);
    fn remove_passkey(ref self: T, x: u256, y: u256);
    fn create_session(ref self: T, key: felt252, token: starknet::ContractAddress, limit: u256, expires_at: u64, recipient: starknet::ContractAddress);
    fn revoke_session(ref self: T, key: felt252);
    fn set_recovery(ref self: T, guardians: Array<starknet::ContractAddress>, threshold: u32, timelock_secs: u64);
    fn cancel_recovery(ref self: T);
    fn upgrade(ref self: T, class_hash: starknet::ClassHash);
    // Guardians, and anyone once a recovery is due.
    fn guardian_lock(ref self: T);
    fn approve_recovery(ref self: T, new_x: u256, new_y: u256);
    fn execute_recovery(ref self: T);
    // Views
    fn get_nonce(self: @T) -> felt252;
    fn get_passkeys(self: @T) -> Array<(u256, u256)>;
    fn get_rp_id_hash(self: @T) -> u256;
    fn is_locked(self: @T) -> bool;
    fn get_lock(self: @T) -> Option<LockState>;
    /// (per_tx, daily); zeros when the token has no limit.
    fn get_limit(self: @T, token: starknet::ContractAddress) -> (u256, u256);
    fn spent_today(self: @T, token: starknet::ContractAddress) -> u256;
    fn allowlist_on(self: @T) -> bool;
    fn get_allowlist(self: @T) -> Array<starknet::ContractAddress>;
    fn get_recovery_config(self: @T) -> (Array<starknet::ContractAddress>, u32, u64);
    fn get_recovery(self: @T) -> Recovery;
    fn get_session(self: @T, key: felt252) -> Session;
    fn session_epoch(self: @T) -> u32;
}

#[starknet::contract]
pub mod KlyroAccount {
    use core::ecdsa::check_ecdsa_signature;
    use core::num::traits::Zero;
    use core::poseidon::poseidon_hash_span;
    use starknet::account::Call;
    use starknet::storage::{Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::syscalls::{call_contract_syscall, replace_class_syscall};
    use starknet::secp256_trait::Secp256Trait;
    use starknet::secp256r1::Secp256r1Point;
    use starknet::{ClassHash, ContractAddress, SyscallResultTrait, get_block_timestamp, get_caller_address, get_contract_address, get_tx_info};
    use super::{LockState, Recovery, Session, WebAuthnSignature};
    use super::webauthn::{joint_challenge, verify};

    const DOMAIN: felt252 = 'KLYRO_SN_V1';
    /// Most accounts one joint signature may cover.
    const MAX_JOINT: u32 = 8;
    const SESSION_DOMAIN: felt252 = 'KLYRO_SN_SESSION';
    const DAY: u64 = 86400;
    const MAX_PASSKEYS: u32 = 5;
    const MAX_GUARDIANS: u32 = 7;
    const MAX_ALLOWLIST: u32 = 50;
    const MAX_BATCH: u32 = 10;
    const MIN_TIMELOCK: u64 = 600;
    const MAX_TIMELOCK: u64 = 30 * 86400;
    const MAX_SESSION: u64 = 30 * 86400;
    /// 2^100: an approval of this much or more is refused.
    const UNLIMITED: u256 = 0x10000000000000000000000000;
    const TRANSFER: felt252 = selector!("transfer");
    const APPROVE: felt252 = selector!("approve");
    const INCREASE: felt252 = selector!("increase_allowance");
    const INCREASE_CAMEL: felt252 = selector!("increaseAllowance");

    #[storage]
    struct Storage {
        rp_id_hash: u256,
        nonce: felt252,
        // Passkeys: a list (index -> key) and an index by key hash (position + 1; 0 = absent).
        pk_count: u32,
        pk_x: Map<u32, u256>,
        pk_y: Map<u32, u256>,
        pk_pos: Map<felt252, u32>,
        // Lock: zero `locked_by` means unlocked.
        locked_by: ContractAddress,
        locked_at: u64,
        // Limits; a token is limited when its daily limit is non-zero.
        limit_per_tx: Map<ContractAddress, u256>,
        limit_daily: Map<ContractAddress, u256>,
        spent_day: Map<ContractAddress, u64>,
        spent: Map<ContractAddress, u256>,
        // Allowlist.
        al_on: bool,
        al_count: u32,
        al_at: Map<u32, ContractAddress>,
        al_pos: Map<ContractAddress, u32>,
        // Recovery config.
        g_count: u32,
        g_at: Map<u32, ContractAddress>,
        g_pos: Map<ContractAddress, u32>,
        threshold: u32,
        timelock: u64,
        // Pending recovery: approvals are kept per round, so a new round starts clean.
        rec_round: u32,
        rec_active: bool,
        rec_x: u256,
        rec_y: u256,
        rec_count: u32,
        rec_at: Map<(u32, u32), ContractAddress>,
        rec_approved: Map<(u32, ContractAddress), bool>,
        rec_executable_at: u64,
        // Sessions: voided by a recovery (the epoch moves on).
        epoch: u32,
        sessions: Map<felt252, Session>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        Executed: Executed,
        Changed: Changed,
        SessionUsed: SessionUsed,
    }
    #[derive(Drop, starknet::Event)]
    pub struct Executed {
        #[key]
        pub nonce: felt252,
        pub calls: u32,
    }
    /// Every settings change, with who made it, for the security timeline.
    #[derive(Drop, starknet::Event)]
    pub struct Changed {
        #[key]
        pub what: felt252,
        pub by: ContractAddress,
    }
    #[derive(Drop, starknet::Event)]
    pub struct SessionUsed {
        #[key]
        pub key: felt252,
        pub recipient: ContractAddress,
        pub amount: u256,
    }

    pub mod Errors {
        pub const BAD_NONCE: felt252 = 'klyro: bad nonce';
        pub const EXPIRED: felt252 = 'klyro: expired';
        pub const BAD_SIGNATURE: felt252 = 'klyro: bad signature';
        pub const NOT_SIGNER: felt252 = 'klyro: not a signer';
        pub const LOCKED: felt252 = 'klyro: locked';
        pub const PER_TX_LIMIT: felt252 = 'klyro: per-transfer limit';
        pub const DAILY_LIMIT: felt252 = 'klyro: daily limit';
        pub const APPROVE_LIMITED: felt252 = 'klyro: approve limited token';
        pub const UNLIMITED: felt252 = 'klyro: unlimited approval';
        pub const NOT_ALLOWED: felt252 = 'klyro: not on allowlist';
        pub const ALLOWLIST_FULL: felt252 = 'klyro: allowlist full';
        pub const ONLY_SELF: felt252 = 'klyro: only the account';
        pub const BAD_BATCH: felt252 = 'klyro: bad batch';
        pub const LAST_PASSKEY: felt252 = 'klyro: last passkey';
        pub const TOO_MANY_PASSKEYS: felt252 = 'klyro: too many passkeys';
        pub const DUPLICATE_PASSKEY: felt252 = 'klyro: passkey already added';
        pub const BAD_KEY: felt252 = 'klyro: bad passkey';
        pub const BAD_SESSION: felt252 = 'klyro: bad session';
        pub const SESSION_EXPIRED: felt252 = 'klyro: session expired';
        pub const SESSION_VOIDED: felt252 = 'klyro: session voided';
        pub const SESSION_RECIPIENT: felt252 = 'klyro: session recipient';
        pub const SESSION_LIMIT: felt252 = 'klyro: session limit';
        pub const BAD_RECOVERY: felt252 = 'klyro: bad recovery config';
        pub const NOT_GUARDIAN: felt252 = 'klyro: not a guardian';
        pub const ALREADY_APPROVED: felt252 = 'klyro: already approved';
        pub const NO_RECOVERY: felt252 = 'klyro: no recovery';
        pub const THRESHOLD: felt252 = 'klyro: threshold not met';
        pub const TIMELOCK: felt252 = 'klyro: timelock active';
        pub const SIMULATED: felt252 = 'klyro: simulated';
    }

    #[constructor]
    fn constructor(ref self: ContractState, pk_x: u256, pk_y: u256, rp_id_hash: u256) {
        self.rp_id_hash.write(rp_id_hash);
        add_key(ref self, pk_x, pk_y);
    }

    fn me() -> ContractAddress {
        get_contract_address()
    }

    fn only_self() {
        assert(get_caller_address() == me(), Errors::ONLY_SELF);
    }

    fn changed(ref self: ContractState, what: felt252, by: ContractAddress) {
        self.emit(Changed { what, by });
    }

    fn key_id(x: u256, y: u256) -> felt252 {
        poseidon_hash_span(array![x.low.into(), x.high.into(), y.low.into(), y.high.into()].span())
    }

    fn valid_point(x: u256, y: u256) -> bool {
        match Secp256Trait::<Secp256r1Point>::secp256_ec_new_syscall(x, y) {
            Result::Ok(Option::Some(_)) => true,
            _ => false,
        }
    }

    fn add_key(ref self: ContractState, x: u256, y: u256) {
        assert(valid_point(x, y), Errors::BAD_KEY);
        let id = key_id(x, y);
        assert(self.pk_pos.read(id) == 0, Errors::DUPLICATE_PASSKEY);
        let n = self.pk_count.read();
        assert(n < MAX_PASSKEYS, Errors::TOO_MANY_PASSKEYS);
        self.pk_x.write(n, x);
        self.pk_y.write(n, y);
        self.pk_pos.write(id, n + 1);
        self.pk_count.write(n + 1);
    }

    fn clear_keys(ref self: ContractState) {
        let n = self.pk_count.read();
        for i in 0..n {
            self.pk_pos.write(key_id(self.pk_x.read(i), self.pk_y.read(i)), 0);
        };
        self.pk_count.write(0);
    }

    fn is_guardian(self: @ContractState, a: ContractAddress) -> bool {
        self.g_pos.read(a) != 0
    }

    fn clear_recovery(ref self: ContractState) {
        if self.rec_active.read() {
            self.rec_active.write(false);
            self.rec_count.write(0);
            self.rec_executable_at.write(0);
            self.rec_round.write(self.rec_round.read() + 1);
        }
    }

    fn hash_calls(calls: Span<Call>) -> felt252 {
        let mut hashes: Array<felt252> = array![];
        for c in calls {
            let to: felt252 = (*c.to).into();
            hashes.append(poseidon_hash_span(array![to, *c.selector, poseidon_hash_span(*c.calldata)].span()));
        };
        poseidon_hash_span(hashes.span())
    }

    fn signing_hash(calls: Span<Call>, nonce: felt252, expires_at: u64) -> felt252 {
        let me: felt252 = me().into();
        poseidon_hash_span(array![DOMAIN, get_tx_info().chain_id, me, nonce, expires_at.into(), hash_calls(calls)].span())
    }

    fn session_hash(self: @ContractState, key: felt252, recipient: ContractAddress, amount: u256, expires_at: u64) -> felt252 {
        let s = self.sessions.read(key);
        let me: felt252 = me().into();
        poseidon_hash_span(
            array![SESSION_DOMAIN, get_tx_info().chain_id, me, key, s.nonce, s.token.into(), recipient.into(), amount.low.into(), amount.high.into(), expires_at.into()].span(),
        )
    }

    fn check_allowed(self: @ContractState, to: ContractAddress) {
        if self.al_on.read() {
            assert(self.al_pos.read(to) != 0, Errors::NOT_ALLOWED);
        }
    }

    fn amount_at(data: Span<felt252>, i: usize) -> u256 {
        u256 { low: (*data.at(i)).try_into().unwrap(), high: (*data.at(i + 1)).try_into().unwrap() }
    }

    /// Lock, allowlist, approvals and limits, for one outgoing call.
    fn guard(ref self: ContractState, c: @Call) {
        if *c.to == me() {
            return; // the account's own settings (alone in their batch): always allowed, so the owner can unlock
        }
        assert(self.locked_by.read().is_zero(), Errors::LOCKED);
        let sel = *c.selector;
        let token = *c.to;
        let data = *c.calldata;
        let daily = self.limit_daily.read(token);
        if sel == APPROVE || sel == INCREASE || sel == INCREASE_CAMEL {
            assert(daily.is_zero(), Errors::APPROVE_LIMITED);
            assert(data.len() >= 3, Errors::UNLIMITED);
            check_allowed(@self, (*data.at(0)).try_into().unwrap());
            assert(amount_at(data, 1) < UNLIMITED, Errors::UNLIMITED);
        }
        if sel == TRANSFER && data.len() >= 3 {
            check_allowed(@self, (*data.at(0)).try_into().unwrap());
            if !daily.is_zero() {
                let amount = amount_at(data, 1);
                assert(amount <= self.limit_per_tx.read(token), Errors::PER_TX_LIMIT);
                let day = get_block_timestamp() / DAY;
                let spent = if self.spent_day.read(token) == day { self.spent.read(token) } else { 0 };
                let total = spent + amount;
                assert(total <= daily, Errors::DAILY_LIMIT);
                self.spent_day.write(token, day);
                self.spent.write(token, total);
            }
        }
    }

    fn check_batch(calls: Span<Call>) {
        let n = calls.len();
        assert(n > 0 && n <= MAX_BATCH, Errors::BAD_BATCH);
        if n > 1 {
            // A settings change rides alone, so a batch can never mix one with payments.
            for c in calls {
                assert(*c.to != me(), Errors::BAD_BATCH);
            };
        }
    }

    fn run(ref self: ContractState, calls: Span<Call>) -> Array<Span<felt252>> {
        let mut out: Array<Span<felt252>> = array![];
        for c in calls {
            guard(ref self, c);
            out.append(call_contract_syscall(*c.to, *c.selector, *c.calldata).unwrap_syscall());
        };
        out
    }

    fn execute_with(ref self: ContractState, calls: Array<Call>, nonce: felt252, expires_at: u64, signature: WebAuthnSignature, joint: Option<(Span<u256>, u32)>) -> Array<Span<felt252>> {
        check_batch(calls.span());
        assert(nonce == self.nonce.read(), Errors::BAD_NONCE);
        assert(get_block_timestamp() <= expires_at, Errors::EXPIRED);
        assert(self.pk_pos.read(key_id(signature.x, signature.y)) != 0, Errors::NOT_SIGNER);
        let h: u256 = signing_hash(calls.span(), nonce, expires_at).into();
        let challenge = match joint {
            Option::Some((hashes, index)) => {
                assert(hashes.len() >= 2 && hashes.len() <= MAX_JOINT && index < hashes.len(), Errors::BAD_SIGNATURE);
                assert(*hashes.at(index) == h, Errors::BAD_SIGNATURE);
                joint_challenge(hashes)
            },
            Option::None => h,
        };
        assert(verify(challenge, @signature, signature.x, signature.y, self.rp_id_hash.read()), Errors::BAD_SIGNATURE);
        self.nonce.write(nonce + 1);
        let out = run(ref self, calls.span());
        self.emit(Executed { nonce, calls: calls.len() });
        out
    }

    #[abi(embed_v0)]
    impl KlyroAccountImpl of super::IKlyroAccount<ContractState> {
        fn execute_signed(ref self: ContractState, calls: Array<Call>, nonce: felt252, expires_at: u64, signature: WebAuthnSignature) -> Array<Span<felt252>> {
            execute_with(ref self, calls, nonce, expires_at, signature, Option::None)
        }

        fn execute_joint(ref self: ContractState, calls: Array<Call>, nonce: felt252, expires_at: u64, signature: WebAuthnSignature, hashes: Array<u256>, index: u32) -> Array<Span<felt252>> {
            execute_with(ref self, calls, nonce, expires_at, signature, Option::Some((hashes.span(), index)))
        }

        fn execute_session(ref self: ContractState, key: felt252, recipient: ContractAddress, amount: u256, expires_at: u64, r: felt252, s: felt252) {
            let mut sess = self.sessions.read(key);
            let now = get_block_timestamp();
            assert(!sess.token.is_zero(), Errors::BAD_SESSION);
            assert(now < sess.expires_at, Errors::SESSION_EXPIRED);
            assert(sess.epoch == self.epoch.read(), Errors::SESSION_VOIDED);
            assert(now <= expires_at, Errors::EXPIRED);
            assert(sess.recipient.is_zero() || sess.recipient == recipient, Errors::SESSION_RECIPIENT);
            assert(sess.spent + amount <= sess.limit, Errors::SESSION_LIMIT);
            let h = session_hash(@self, key, recipient, amount, expires_at);
            assert(check_ecdsa_signature(h, key, r, s), Errors::BAD_SIGNATURE);
            sess.spent += amount;
            sess.nonce += 1;
            self.sessions.write(key, sess);
            let call = Call { to: sess.token, selector: TRANSFER, calldata: array![recipient.into(), amount.low.into(), amount.high.into()].span() };
            run(ref self, array![call].span());
            self.emit(SessionUsed { key, recipient, amount });
        }

        fn simulate(ref self: ContractState, calls: Array<Call>) {
            check_batch(calls.span());
            run(ref self, calls.span());
            core::panic_with_felt252(Errors::SIMULATED);
        }

        fn signing_hash(self: @ContractState, calls: Array<Call>, nonce: felt252, expires_at: u64) -> felt252 {
            signing_hash(calls.span(), nonce, expires_at)
        }

        fn session_hash(self: @ContractState, key: felt252, recipient: ContractAddress, amount: u256, expires_at: u64) -> felt252 {
            session_hash(self, key, recipient, amount, expires_at)
        }

        fn set_limit(ref self: ContractState, token: ContractAddress, per_tx: u256, daily: u256) {
            only_self();
            assert(!per_tx.is_zero() && !daily.is_zero() && per_tx <= daily, 'klyro: bad limit');
            self.limit_per_tx.write(token, per_tx);
            self.limit_daily.write(token, daily);
            changed(ref self, 'limit_set', me());
        }
        fn remove_limit(ref self: ContractState, token: ContractAddress) {
            only_self();
            self.limit_per_tx.write(token, 0);
            self.limit_daily.write(token, 0);
            changed(ref self, 'limit_removed', me());
        }

        fn set_allowlist(ref self: ContractState, on: bool) {
            only_self();
            self.al_on.write(on);
            changed(ref self, if on { 'allowlist_on' } else { 'allowlist_off' }, me());
        }
        fn allow(ref self: ContractState, address: ContractAddress) {
            only_self();
            if self.al_pos.read(address) != 0 {
                return;
            }
            let n = self.al_count.read();
            assert(n < MAX_ALLOWLIST, Errors::ALLOWLIST_FULL);
            self.al_at.write(n, address);
            self.al_pos.write(address, n + 1);
            self.al_count.write(n + 1);
            changed(ref self, 'allowed', me());
        }
        fn disallow(ref self: ContractState, address: ContractAddress) {
            only_self();
            let pos = self.al_pos.read(address);
            if pos == 0 {
                return;
            }
            // Swap the last entry into the gap.
            let last = self.al_count.read() - 1;
            let moved = self.al_at.read(last);
            self.al_at.write(pos - 1, moved);
            self.al_pos.write(moved, pos);
            self.al_pos.write(address, 0);
            self.al_count.write(last);
            changed(ref self, 'disallowed', me());
        }

        fn lock(ref self: ContractState) {
            only_self();
            self.locked_by.write(me());
            self.locked_at.write(get_block_timestamp());
            changed(ref self, 'locked', me());
        }
        fn guardian_lock(ref self: ContractState) {
            let g = get_caller_address();
            assert(is_guardian(@self, g), Errors::NOT_GUARDIAN);
            self.locked_by.write(g);
            self.locked_at.write(get_block_timestamp());
            changed(ref self, 'locked', g);
        }
        fn unlock(ref self: ContractState) {
            only_self();
            self.locked_by.write(Zero::zero());
            self.locked_at.write(0);
            changed(ref self, 'unlocked', me());
        }

        fn add_passkey(ref self: ContractState, x: u256, y: u256) {
            only_self();
            add_key(ref self, x, y);
            changed(ref self, 'passkey_added', me());
        }
        fn remove_passkey(ref self: ContractState, x: u256, y: u256) {
            only_self();
            let id = key_id(x, y);
            let pos = self.pk_pos.read(id);
            assert(pos != 0, Errors::NOT_SIGNER);
            let n = self.pk_count.read();
            assert(n > 1, Errors::LAST_PASSKEY);
            let last = n - 1;
            let (lx, ly) = (self.pk_x.read(last), self.pk_y.read(last));
            self.pk_x.write(pos - 1, lx);
            self.pk_y.write(pos - 1, ly);
            self.pk_pos.write(key_id(lx, ly), pos);
            self.pk_pos.write(id, 0);
            self.pk_count.write(last);
            changed(ref self, 'passkey_removed', me());
        }

        fn create_session(ref self: ContractState, key: felt252, token: ContractAddress, limit: u256, expires_at: u64, recipient: ContractAddress) {
            only_self();
            let now = get_block_timestamp();
            assert(key != 0 && !token.is_zero() && !limit.is_zero(), Errors::BAD_SESSION);
            assert(expires_at > now && expires_at <= now + MAX_SESSION && recipient != me(), Errors::BAD_SESSION);
            let nonce = self.sessions.read(key).nonce; // never reuse a nonce for the same key
            self.sessions.write(key, Session { token, limit, spent: 0, expires_at, recipient, epoch: self.epoch.read(), nonce });
            changed(ref self, 'session_created', me());
        }
        fn revoke_session(ref self: ContractState, key: felt252) {
            only_self();
            let mut s = self.sessions.read(key);
            s.expires_at = 0;
            self.sessions.write(key, s);
            changed(ref self, 'session_revoked', me());
        }

        fn set_recovery(ref self: ContractState, guardians: Array<ContractAddress>, threshold: u32, timelock_secs: u64) {
            only_self();
            let n = guardians.len();
            assert(n <= MAX_GUARDIANS && timelock_secs >= MIN_TIMELOCK && timelock_secs <= MAX_TIMELOCK, Errors::BAD_RECOVERY);
            assert((n == 0 && threshold == 0) || (n > 0 && threshold > 0 && threshold <= n), Errors::BAD_RECOVERY);
            let old = self.g_count.read();
            for i in 0..old {
                self.g_pos.write(self.g_at.read(i), 0);
            };
            let mut i: u32 = 0;
            for g in guardians.span() {
                assert(*g != me() && !(*g).is_zero() && self.g_pos.read(*g) == 0, Errors::BAD_RECOVERY);
                self.g_at.write(i, *g);
                self.g_pos.write(*g, i + 1);
                i += 1;
            };
            self.g_count.write(n);
            self.threshold.write(threshold);
            self.timelock.write(timelock_secs);
            clear_recovery(ref self);
            changed(ref self, 'recovery_set', me());
        }
        fn cancel_recovery(ref self: ContractState) {
            only_self();
            clear_recovery(ref self);
            changed(ref self, 'recovery_cancelled', me());
        }
        fn approve_recovery(ref self: ContractState, new_x: u256, new_y: u256) {
            let g = get_caller_address();
            assert(is_guardian(@self, g), Errors::NOT_GUARDIAN);
            assert(valid_point(new_x, new_y), Errors::BAD_KEY);
            // Another key than the pending one starts a new round.
            if !self.rec_active.read() || self.rec_x.read() != new_x || self.rec_y.read() != new_y {
                clear_recovery(ref self);
                self.rec_active.write(true);
                self.rec_x.write(new_x);
                self.rec_y.write(new_y);
            }
            let round = self.rec_round.read();
            assert(!self.rec_approved.read((round, g)), Errors::ALREADY_APPROVED);
            self.rec_approved.write((round, g), true);
            let n = self.rec_count.read();
            self.rec_at.write((round, n), g);
            self.rec_count.write(n + 1);
            if self.rec_executable_at.read() == 0 && n + 1 >= self.threshold.read() {
                self.rec_executable_at.write(get_block_timestamp() + self.timelock.read());
            }
            changed(ref self, 'recovery_approved', g);
        }
        /// After the threshold and timelock: the new key replaces every passkey and sessions are voided.
        fn execute_recovery(ref self: ContractState) {
            assert(self.rec_active.read(), Errors::NO_RECOVERY);
            let at = self.rec_executable_at.read();
            assert(at != 0, Errors::THRESHOLD);
            assert(get_block_timestamp() >= at, Errors::TIMELOCK);
            let (x, y) = (self.rec_x.read(), self.rec_y.read());
            clear_keys(ref self);
            add_key(ref self, x, y);
            self.epoch.write(self.epoch.read() + 1);
            clear_recovery(ref self);
            changed(ref self, 'recovered', get_caller_address());
        }

        fn upgrade(ref self: ContractState, class_hash: ClassHash) {
            only_self();
            assert(!class_hash.is_zero(), 'klyro: bad class');
            replace_class_syscall(class_hash).unwrap_syscall();
            changed(ref self, 'upgraded', me());
        }

        fn get_nonce(self: @ContractState) -> felt252 {
            self.nonce.read()
        }
        fn get_passkeys(self: @ContractState) -> Array<(u256, u256)> {
            let mut out = array![];
            for i in 0..self.pk_count.read() {
                out.append((self.pk_x.read(i), self.pk_y.read(i)));
            };
            out
        }
        fn get_rp_id_hash(self: @ContractState) -> u256 {
            self.rp_id_hash.read()
        }
        fn is_locked(self: @ContractState) -> bool {
            !self.locked_by.read().is_zero()
        }
        fn get_lock(self: @ContractState) -> Option<LockState> {
            let by = self.locked_by.read();
            if by.is_zero() { Option::None } else { Option::Some(LockState { by, at: self.locked_at.read() }) }
        }
        fn get_limit(self: @ContractState, token: ContractAddress) -> (u256, u256) {
            (self.limit_per_tx.read(token), self.limit_daily.read(token))
        }
        fn spent_today(self: @ContractState, token: ContractAddress) -> u256 {
            if self.spent_day.read(token) == get_block_timestamp() / DAY { self.spent.read(token) } else { 0 }
        }
        fn allowlist_on(self: @ContractState) -> bool {
            self.al_on.read()
        }
        fn get_allowlist(self: @ContractState) -> Array<ContractAddress> {
            let mut out = array![];
            for i in 0..self.al_count.read() {
                out.append(self.al_at.read(i));
            };
            out
        }
        fn get_recovery_config(self: @ContractState) -> (Array<ContractAddress>, u32, u64) {
            let mut out = array![];
            for i in 0..self.g_count.read() {
                out.append(self.g_at.read(i));
            };
            (out, self.threshold.read(), self.timelock.read())
        }
        fn get_recovery(self: @ContractState) -> Recovery {
            let round = self.rec_round.read();
            let mut approvals = array![];
            for i in 0..self.rec_count.read() {
                approvals.append(self.rec_at.read((round, i)));
            };
            Recovery { active: self.rec_active.read(), new_x: self.rec_x.read(), new_y: self.rec_y.read(), approvals, executable_at: self.rec_executable_at.read() }
        }
        fn get_session(self: @ContractState, key: felt252) -> Session {
            self.sessions.read(key)
        }
        fn session_epoch(self: @ContractState) -> u32 {
            self.epoch.read()
        }
    }
}
