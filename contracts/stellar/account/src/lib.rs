//! Klyro smart account for Stellar (Soroban).
//!
//! A custom account: every action that needs this account's authorization reaches
//! `__check_auth`, which accepts one of two signatures over the Soroban authorization payload:
//!
//! * **Passkey** (WebAuthn, P-256). The payload is the WebAuthn challenge, so the check is:
//!   the key is registered, `clientDataJSON` is a `webauthn.get` whose challenge is
//!   `base64url(payload)`, `authenticatorData` carries the registered rpIdHash and the UP and UV
//!   flags, and the signature verifies over `authenticatorData || sha256(clientDataJSON)`.
//! * **Session key** (Ed25519), created by the passkey for an app. It can only call `transfer`
//!   on its one token, from this account, within its own limit, before it expires, and (when set)
//!   to its one recipient. It can never manage the account.
//!
//! Every `transfer` (and `approve`, `burn`) of a token with a configured limit is also held to
//! the account's per-transfer and daily limits, whichever signer authorized it.
//! Guardians (any Stellar addresses) can rotate the passkey after a threshold and a timelock;
//! the owner can cancel, and a recovery voids every session key.
//!
//! Security controls, enforced here for every signer:
//! * **Allowlist:** when on, transfers and approvals from this account may only go to approved
//!   addresses.
//! * **Emergency lock:** the owner or any guardian can lock the account. While locked, nothing
//!   but the account's own settings can be authorized and session keys are refused. Only the
//!   owner's passkey unlocks.
//! * **Unlimited approvals** (an allowance at or above 2^100) are always refused.
//! * **Batching:** `execute` runs several calls in one signature, each held to the same rules.
#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    symbol_short, Address, Bytes, BytesN, Env, Symbol, TryFromVal, Val, Vec,
};

/// Longest a session key may live, in seconds.
pub const MAX_SESSION_SECS: u64 = 30 * 86_400;
pub const MAX_PASSKEYS: u32 = 5;
pub const MAX_GUARDIANS: u32 = 7;
pub const MIN_TIMELOCK_SECS: u64 = 600;
pub const MAX_TIMELOCK_SECS: u64 = 30 * 86_400;
pub const MAX_ALLOWLIST: u32 = 50;
pub const MAX_BATCH: u32 = 10;
/// How long an announced upgrade waits before it can run: time for the owner, a guardian or an alert to stop a signature that was phished.
pub const UPGRADE_DELAY_SECS: u64 = 86_400;
/// An approval at or above this is treated as unlimited and refused.
pub const UNLIMITED_APPROVAL: i128 = 1 << 100;
const DAY: u64 = 86_400;
// The account instance lives about 30 days per bump (5 s ledgers); refreshed on every use.
const TTL_THRESHOLD: u32 = 17_280 * 7;
const TTL_EXTEND_TO: u32 = 17_280 * 30;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    UnknownSigner = 1,
    BadAuthenticatorData = 2,
    RpIdMismatch = 3,
    UserNotVerified = 4,
    BadClientData = 5,
    ChallengeMismatch = 6,
    ClientDataTooLong = 7,
    SessionExpired = 8,
    SessionRevoked = 9,
    SessionNotAllowed = 10,
    SessionLimit = 11,
    RecipientNotAllowed = 12,
    PerTxLimit = 13,
    DailyLimit = 14,
    InvalidLimit = 15,
    InvalidSession = 16,
    LastPasskey = 17,
    TooManyPasskeys = 18,
    PasskeyExists = 19,
    InvalidRecoveryConfig = 20,
    NotGuardian = 21,
    NoRecovery = 22,
    AlreadyApproved = 23,
    ThresholdNotMet = 24,
    TimelockActive = 25,
    InvalidPublicKey = 26,
    ApproveNotAllowed = 27,
    Locked = 28,
    NotAllowlisted = 29,
    AllowlistFull = 30,
    UnlimitedApproval = 31,
    BadBatch = 32,
    RecoveryPending = 33,
    NoPendingUpgrade = 34,
    UpgradeNotReady = 35,
}

/// Published on every change to the account's settings or state, for indexers and the timeline.
/// `what` names the change, `by` is who made it (the account itself, or a guardian).
#[contractevent(topics = ["klyro"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Changed {
    #[topic]
    pub what: Symbol,
    pub by: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LockState {
    /// Who locked it: the account itself (owner) or a guardian.
    pub by: Address,
    pub at: u64,
}

/// One call in a batch: `contract.func(args)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Call {
    pub contract: Address,
    pub func: Symbol,
    pub args: Vec<Val>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Limit {
    pub per_tx: i128,
    pub daily: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Session {
    pub token: Address,
    pub limit: i128,
    pub spent: i128,
    pub expires_at: u64,
    /// Only recipient allowed, or None for any recipient.
    pub recipient: Option<Address>,
    /// Session epoch at creation; a recovery bumps the epoch and voids older sessions.
    pub epoch: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Recovery {
    pub new_key: BytesN<65>,
    pub approvals: Vec<Address>,
    /// 0 until the threshold is met, then when the rotation may execute.
    pub executable_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryConfig {
    pub guardians: Vec<Address>,
    pub threshold: u32,
    pub timelock_secs: u64,
}

#[contracttype]
#[derive(Clone)]
pub struct WebAuthnSignature {
    /// Uncompressed SEC1 P-256 key (65 bytes) of a registered passkey.
    pub key: BytesN<65>,
    pub authenticator_data: Bytes,
    pub client_data_json: Bytes,
    /// Raw r || s, low-S.
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone)]
pub struct SessionSignature {
    pub key: BytesN<32>,
    pub signature: BytesN<64>,
}

/// One passkey assertion that authorizes this account together with the wallet's accounts on other
/// networks (Starknet, and any added later). The WebAuthn challenge is
/// `sha256("KLYRO_JOINT_V1" || hashes[0] || ... || hashes[n-1])`: one signing hash per account, each
/// computed by that account's own rules. This account checks that `hashes[index]` is its own Soroban
/// payload, so the assertion only ever authorizes what each account itself would have signed.
#[contracttype]
#[derive(Clone)]
pub struct JointSignature {
    pub passkey: WebAuthnSignature,
    pub hashes: Vec<BytesN<32>>,
    pub index: u32,
}

/// Most accounts one joint signature may cover.
pub const MAX_JOINT: u32 = 8;
pub const JOINT_DOMAIN: &[u8; 14] = b"KLYRO_JOINT_V1";

#[contracttype]
#[derive(Clone)]
pub enum Signature {
    Passkey(WebAuthnSignature),
    Session(SessionSignature),
    Joint(JointSignature),
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Passkeys,
    RpIdHash,
    Limit(Address),
    /// (day number, amount spent that day)
    Spent(Address),
    RecoveryConfig,
    Recovery,
    SessionEpoch,
    Session(BytesN<32>),
    AllowlistOn,
    Allowlist,
    Lock,
    /// (wasm hash, when it may run)
    PendingUpgrade,
}

#[contract]
pub struct KlyroAccount;

/// Keeps this account's instance alive. Only the instance: `storage().instance().extend_ttl`
/// would also extend the shared 20 KB WASM code entry, making every account pay its rent.
/// The operator keeps the code alive (`stellar contract extend --wasm-hash ...`).
fn bump(env: &Env) {
    env.deployer().extend_ttl_for_contract_instance(env.current_contract_address(), TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn passkeys(env: &Env) -> Vec<BytesN<65>> {
    env.storage().instance().get(&Key::Passkeys).unwrap_or_else(|| Vec::new(env))
}

fn changed(env: &Env, what: &str, by: Address) {
    Changed { what: Symbol::new(env, what), by }.publish(env);
}

fn allowlist(env: &Env) -> Vec<Address> {
    env.storage().instance().get(&Key::Allowlist).unwrap_or_else(|| Vec::new(env))
}

fn locked(env: &Env) -> bool {
    env.storage().instance().has(&Key::Lock)
}

fn session_epoch(env: &Env) -> u32 {
    env.storage().instance().get(&Key::SessionEpoch).unwrap_or(0)
}

fn check_key(key: &BytesN<65>) -> Result<(), Error> {
    if key.get(0) != Some(4) {
        return Err(Error::InvalidPublicKey);
    }
    Ok(())
}

#[contractimpl]
impl KlyroAccount {
    /// `passkey` is the uncompressed P-256 key; `rp_id_hash` is sha256 of the WebAuthn relying party id.
    pub fn __constructor(env: Env, passkey: BytesN<65>, rp_id_hash: BytesN<32>) -> Result<(), Error> {
        check_key(&passkey)?;
        let mut keys = Vec::new(&env);
        keys.push_back(passkey);
        env.storage().instance().set(&Key::Passkeys, &keys);
        env.storage().instance().set(&Key::RpIdHash, &rp_id_hash);
        bump(&env);
        Ok(())
    }

    /* ------------------------------------------------------------ owner actions (passkey) */

    pub fn add_passkey(env: Env, key: BytesN<65>) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        check_key(&key)?;
        let mut keys = passkeys(&env);
        if keys.contains(&key) {
            return Err(Error::PasskeyExists);
        }
        if keys.len() >= MAX_PASSKEYS {
            return Err(Error::TooManyPasskeys);
        }
        keys.push_back(key);
        env.storage().instance().set(&Key::Passkeys, &keys);
        bump(&env);
        changed(&env, "passkey_added", env.current_contract_address());
        Ok(())
    }

    pub fn remove_passkey(env: Env, key: BytesN<65>) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        let mut keys = passkeys(&env);
        let i = keys.first_index_of(&key).ok_or(Error::UnknownSigner)?;
        if keys.len() <= 1 {
            return Err(Error::LastPasskey);
        }
        keys.remove(i);
        env.storage().instance().set(&Key::Passkeys, &keys);
        bump(&env);
        changed(&env, "passkey_removed", env.current_contract_address());
        Ok(())
    }

    /// Per-transfer and daily limits for `token`, in its base units.
    pub fn set_limit(env: Env, token: Address, per_tx: i128, daily: i128) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        if per_tx <= 0 || daily <= 0 || per_tx > daily {
            return Err(Error::InvalidLimit);
        }
        env.storage().instance().set(&Key::Limit(token), &Limit { per_tx, daily });
        bump(&env);
        changed(&env, "limit_set", env.current_contract_address());
        Ok(())
    }

    pub fn remove_limit(env: Env, token: Address) {
        env.current_contract_address().require_auth();
        env.storage().instance().remove(&Key::Limit(token));
        bump(&env);
        changed(&env, "limit_removed", env.current_contract_address());
    }

    /// Sets the guardians, threshold and timelock, and cancels any pending recovery.
    pub fn set_recovery(env: Env, guardians: Vec<Address>, threshold: u32, timelock_secs: u64) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        let me = env.current_contract_address();
        if guardians.len() > MAX_GUARDIANS || !(MIN_TIMELOCK_SECS..=MAX_TIMELOCK_SECS).contains(&timelock_secs) {
            return Err(Error::InvalidRecoveryConfig);
        }
        for (i, g) in guardians.iter().enumerate() {
            if g == me || guardians.first_index_of(&g) != Some(i as u32) {
                return Err(Error::InvalidRecoveryConfig);
            }
        }
        if (guardians.is_empty() && threshold != 0) || (!guardians.is_empty() && (threshold == 0 || threshold > guardians.len())) {
            return Err(Error::InvalidRecoveryConfig);
        }
        env.storage().instance().set(&Key::RecoveryConfig, &RecoveryConfig { guardians, threshold, timelock_secs });
        env.storage().instance().remove(&Key::Recovery);
        bump(&env);
        changed(&env, "recovery_set", me);
        Ok(())
    }

    /// Gives an app an Ed25519 key that can send up to `limit` of `token` until `expires_at`.
    pub fn create_session(env: Env, key: BytesN<32>, token: Address, limit: i128, expires_at: u64, recipient: Option<Address>) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        let now = env.ledger().timestamp();
        if limit <= 0 || expires_at <= now || expires_at > now + MAX_SESSION_SECS || recipient == Some(env.current_contract_address()) {
            return Err(Error::InvalidSession);
        }
        let s = Session { token, limit, spent: 0, expires_at, recipient, epoch: session_epoch(&env) };
        let k = Key::Session(key);
        env.storage().persistent().set(&k, &s);
        let ledgers = ((expires_at - now) / 5 + 17_280) as u32;
        env.storage().persistent().extend_ttl(&k, ledgers, ledgers);
        bump(&env);
        changed(&env, "session_created", env.current_contract_address());
        Ok(())
    }

    pub fn revoke_session(env: Env, key: BytesN<32>) {
        env.current_contract_address().require_auth();
        env.storage().persistent().remove(&Key::Session(key));
        bump(&env);
        changed(&env, "session_revoked", env.current_contract_address());
    }

    pub fn cancel_recovery(env: Env) {
        env.current_contract_address().require_auth();
        env.storage().instance().remove(&Key::Recovery);
        bump(&env);
        changed(&env, "recovery_cancelled", env.current_contract_address());
    }

    /// Turns the allowlist on or off. While on, transfers and approvals from this account may
    /// only go to addresses on it.
    pub fn set_allowlist(env: Env, on: bool) {
        env.current_contract_address().require_auth();
        if on {
            env.storage().instance().set(&Key::AllowlistOn, &true);
        } else {
            env.storage().instance().remove(&Key::AllowlistOn);
        }
        bump(&env);
        changed(&env, if on { "allowlist_on" } else { "allowlist_off" }, env.current_contract_address());
    }

    pub fn allow(env: Env, address: Address) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        let mut list = allowlist(&env);
        if !list.contains(&address) {
            if list.len() >= MAX_ALLOWLIST {
                return Err(Error::AllowlistFull);
            }
            list.push_back(address);
            env.storage().instance().set(&Key::Allowlist, &list);
        }
        bump(&env);
        changed(&env, "allowed", env.current_contract_address());
        Ok(())
    }

    pub fn disallow(env: Env, address: Address) {
        env.current_contract_address().require_auth();
        let mut list = allowlist(&env);
        if let Some(i) = list.first_index_of(&address) {
            list.remove(i);
            env.storage().instance().set(&Key::Allowlist, &list);
        }
        bump(&env);
        changed(&env, "disallowed", env.current_contract_address());
    }

    /// Emergency lock by the owner: refuses every outgoing call and every session key.
    pub fn lock(env: Env) {
        let me = env.current_contract_address();
        me.require_auth();
        env.storage().instance().set(&Key::Lock, &LockState { by: me.clone(), at: env.ledger().timestamp() });
        bump(&env);
        changed(&env, "locked", me);
    }

    /// Emergency lock by a guardian, for when the owner cannot act (a stolen phone with an
    /// unlocked app, a compromised session). Only the owner's passkey unlocks.
    pub fn guardian_lock(env: Env, guardian: Address) -> Result<(), Error> {
        guardian.require_auth();
        let cfg: RecoveryConfig = env.storage().instance().get(&Key::RecoveryConfig).ok_or(Error::NotGuardian)?;
        if !cfg.guardians.contains(&guardian) {
            return Err(Error::NotGuardian);
        }
        env.storage().instance().set(&Key::Lock, &LockState { by: guardian.clone(), at: env.ledger().timestamp() });
        bump(&env);
        changed(&env, "locked", guardian);
        Ok(())
    }

    pub fn unlock(env: Env) {
        env.current_contract_address().require_auth();
        env.storage().instance().remove(&Key::Lock);
        bump(&env);
        changed(&env, "unlocked", env.current_contract_address());
    }

    /// Runs up to MAX_BATCH calls under one signature. Each is held to the lock, the allowlist,
    /// the approval rule and the limits, exactly as if it had been authorized on its own.
    /// Calls back into this account are refused (set settings with their own functions).
    pub fn execute(env: Env, calls: Vec<Call>) -> Result<Vec<Val>, Error> {
        let me = env.current_contract_address();
        me.require_auth();
        if calls.is_empty() || calls.len() > MAX_BATCH {
            return Err(Error::BadBatch);
        }
        let mut out = Vec::new(&env);
        for c in calls.iter() {
            if c.contract == me {
                return Err(Error::BadBatch);
            }
            guard(&env, &ContractContext { contract: c.contract.clone(), fn_name: c.func.clone(), args: c.args.clone() })?;
            out.push_back(env.invoke_contract::<Val>(&c.contract, &c.func, c.args));
        }
        bump(&env);
        Ok(out)
    }

    /// Announces an upgrade. It can run after UPGRADE_DELAY_SECS, and until then the owner or any guardian can cancel it.
    pub fn propose_upgrade(env: Env, wasm_hash: BytesN<32>) {
        env.current_contract_address().require_auth();
        let at = env.ledger().timestamp() + UPGRADE_DELAY_SECS;
        env.storage().instance().set(&Key::PendingUpgrade, &(wasm_hash, at));
        bump(&env);
        changed(&env, "upgrade_proposed", env.current_contract_address());
    }

    pub fn cancel_upgrade(env: Env) {
        env.current_contract_address().require_auth();
        env.storage().instance().remove(&Key::PendingUpgrade);
        bump(&env);
        changed(&env, "upgrade_cancelled", env.current_contract_address());
    }

    /// A guardian stops an announced upgrade, for when the owner did not mean it.
    pub fn guardian_cancel_upgrade(env: Env, guardian: Address) -> Result<(), Error> {
        guardian.require_auth();
        let cfg: RecoveryConfig = env.storage().instance().get(&Key::RecoveryConfig).ok_or(Error::NotGuardian)?;
        if !cfg.guardians.contains(&guardian) {
            return Err(Error::NotGuardian);
        }
        env.storage().instance().remove(&Key::PendingUpgrade);
        bump(&env);
        changed(&env, "upgrade_cancelled", guardian);
        Ok(())
    }

    /// Replaces this account's code with the one announced by `propose_upgrade`, once its wait is over.
    /// Owner only; settings, keys and funds stay.
    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        let (hash, at): (BytesN<32>, u64) = env.storage().instance().get(&Key::PendingUpgrade).ok_or(Error::NoPendingUpgrade)?;
        if hash != wasm_hash {
            return Err(Error::NoPendingUpgrade);
        }
        if env.ledger().timestamp() < at {
            return Err(Error::UpgradeNotReady);
        }
        env.storage().instance().remove(&Key::PendingUpgrade);
        env.deployer().update_current_contract_wasm(wasm_hash);
        changed(&env, "upgraded", env.current_contract_address());
        Ok(())
    }
    pub fn pending_upgrade(env: Env) -> Option<(BytesN<32>, u64)> {
        env.storage().instance().get(&Key::PendingUpgrade)
    }

    /* ------------------------------------------------------------ guardian recovery */

    /// A guardian approves rotating the passkey to `new_key`. A different `new_key` than the
    /// pending one starts a fresh request. At the threshold the timelock starts.
    pub fn approve_recovery(env: Env, guardian: Address, new_key: BytesN<65>) -> Result<(), Error> {
        guardian.require_auth();
        check_key(&new_key)?;
        let cfg: RecoveryConfig = env.storage().instance().get(&Key::RecoveryConfig).ok_or(Error::NotGuardian)?;
        if !cfg.guardians.contains(&guardian) {
            return Err(Error::NotGuardian);
        }
        let mut r = match env.storage().instance().get::<_, Recovery>(&Key::Recovery) {
            Some(r) if r.new_key == new_key => r,
            // Once the threshold is met and the wait has started, one guardian cannot restart it with another key.
            // The owner can still cancel it.
            Some(r) if r.executable_at != 0 => return Err(Error::RecoveryPending),
            _ => Recovery { new_key, approvals: Vec::new(&env), executable_at: 0 },
        };
        if r.approvals.contains(&guardian) {
            return Err(Error::AlreadyApproved);
        }
        r.approvals.push_back(guardian.clone());
        if r.executable_at == 0 && r.approvals.len() >= cfg.threshold {
            r.executable_at = env.ledger().timestamp() + cfg.timelock_secs;
        }
        env.storage().instance().set(&Key::Recovery, &r);
        bump(&env);
        changed(&env, "recovery_approved", guardian);
        Ok(())
    }

    /// After the threshold and timelock: the new key replaces every passkey and sessions are voided.
    /// Permissionless: the guardians' approvals and the timelock are the authority.
    pub fn execute_recovery(env: Env) -> Result<(), Error> {
        let r: Recovery = env.storage().instance().get(&Key::Recovery).ok_or(Error::NoRecovery)?;
        if r.executable_at == 0 {
            return Err(Error::ThresholdNotMet);
        }
        if env.ledger().timestamp() < r.executable_at {
            return Err(Error::TimelockActive);
        }
        let mut keys = Vec::new(&env);
        keys.push_back(r.new_key);
        env.storage().instance().set(&Key::Passkeys, &keys);
        env.storage().instance().set(&Key::SessionEpoch, &(session_epoch(&env) + 1));
        env.storage().instance().remove(&Key::Recovery);
        bump(&env);
        changed(&env, "recovered", env.current_contract_address());
        Ok(())
    }

    /* ------------------------------------------------------------ views */

    pub fn passkeys(env: Env) -> Vec<BytesN<65>> {
        passkeys(&env)
    }
    pub fn limit(env: Env, token: Address) -> Option<Limit> {
        env.storage().instance().get(&Key::Limit(token))
    }
    /// Amount of `token` sent today (UTC day of the ledger timestamp).
    pub fn spent_today(env: Env, token: Address) -> i128 {
        let day = env.ledger().timestamp() / DAY;
        match env.storage().instance().get::<_, (u64, i128)>(&Key::Spent(token)) {
            Some((d, n)) if d == day => n,
            _ => 0,
        }
    }
    pub fn session(env: Env, key: BytesN<32>) -> Option<Session> {
        env.storage().persistent().get(&Key::Session(key))
    }
    pub fn recovery_config(env: Env) -> Option<RecoveryConfig> {
        env.storage().instance().get(&Key::RecoveryConfig)
    }
    pub fn recovery(env: Env) -> Option<Recovery> {
        env.storage().instance().get(&Key::Recovery)
    }
    pub fn allowlist_on(env: Env) -> bool {
        env.storage().instance().has(&Key::AllowlistOn)
    }
    pub fn allowlist(env: Env) -> Vec<Address> {
        allowlist(&env)
    }
    pub fn lock_state(env: Env) -> Option<LockState> {
        env.storage().instance().get(&Key::Lock)
    }
}

/* ---------------------------------------------------------------- authorization */

#[contractimpl]
impl CustomAccountInterface for KlyroAccount {
    type Signature = Signature;
    type Error = Error;

    fn __check_auth(env: Env, payload: Hash<32>, signature: Signature, contexts: Vec<Context>) -> Result<(), Error> {
        bump(&env);
        match signature {
            Signature::Passkey(_) | Signature::Joint(_) => {
                let (s, challenge) = match signature {
                    Signature::Passkey(s) => (s, payload.to_array()),
                    Signature::Joint(j) => {
                        let n = j.hashes.len();
                        if n < 2 || n > MAX_JOINT || j.index >= n || j.hashes.get_unchecked(j.index).to_array() != payload.to_array() {
                            return Err(Error::ChallengeMismatch);
                        }
                        (j.passkey, joint_challenge(&env, &j.hashes))
                    }
                    Signature::Session(_) => unreachable!(),
                };
                if !passkeys(&env).contains(&s.key) {
                    return Err(Error::UnknownSigner);
                }
                verify_webauthn(&env, &challenge, &s)?;
                for ctx in contexts.iter() {
                    if let Context::Contract(c) = ctx {
                        guard(&env, &c)?;
                    }
                }
                Ok(())
            }
            Signature::Session(s) => {
                if locked(&env) {
                    return Err(Error::Locked);
                }
                let k = Key::Session(s.key.clone());
                let mut session: Session = env.storage().persistent().get(&k).ok_or(Error::UnknownSigner)?;
                if session.epoch != session_epoch(&env) {
                    return Err(Error::SessionRevoked);
                }
                if env.ledger().timestamp() >= session.expires_at {
                    return Err(Error::SessionExpired);
                }
                let msg: Bytes = payload.to_bytes().into();
                env.crypto().ed25519_verify(&s.key, &msg, &s.signature);
                let me = env.current_contract_address();
                for ctx in contexts.iter() {
                    // A session key can only send its one token from this account. Never manage it.
                    let c = match ctx {
                        Context::Contract(c) if c.contract == session.token && c.fn_name == Symbol::new(&env, "transfer") => c,
                        _ => return Err(Error::SessionNotAllowed),
                    };
                    let (from, to, amount) = transfer_args(&env, &c).ok_or(Error::SessionNotAllowed)?;
                    if from != me || amount <= 0 {
                        return Err(Error::SessionNotAllowed);
                    }
                    if let Some(only) = &session.recipient {
                        if to.as_ref() != Some(only) {
                            return Err(Error::RecipientNotAllowed);
                        }
                    }
                    session.spent = session.spent.checked_add(amount).ok_or(Error::SessionLimit)?;
                    if session.spent > session.limit {
                        return Err(Error::SessionLimit);
                    }
                    guard(&env, &c)?;
                }
                env.storage().persistent().set(&k, &session);
                Ok(())
            }
        }
    }
}

/// `transfer(from, to, amount)`: `to` is None when it is not a plain Address (e.g. muxed).
fn transfer_args(env: &Env, c: &ContractContext) -> Option<(Address, Option<Address>, i128)> {
    if c.args.len() != 3 {
        return None;
    }
    let from = Address::try_from_val(env, &c.args.get(0)?).ok()?;
    let to = Address::try_from_val(env, &c.args.get(1)?).ok();
    let amount = i128::try_from_val(env, &c.args.get(2)?).ok()?;
    Some((from, to, amount))
}

/// Every outgoing call this account authorizes (directly, nested, or in a batch) passes here.
/// Calls to the account itself (its settings, `execute`) are left to their own checks, so the
/// owner can always unlock and change settings.
fn guard(env: &Env, c: &ContractContext) -> Result<(), Error> {
    let me = env.current_contract_address();
    if c.contract == me {
        return Ok(());
    }
    if locked(env) {
        return Err(Error::Locked);
    }
    let name = c.fn_name.clone();
    let is_transfer = name == Symbol::new(env, "transfer");
    let is_approve = name == symbol_short!("approve");
    if is_transfer || is_approve {
        // transfer(from, to, amount) and approve(from, spender, amount, expiration_ledger).
        let from = c.args.get(0).and_then(|v| Address::try_from_val(env, &v).ok());
        if from.as_ref() == Some(&me) {
            let to = c.args.get(1).and_then(|v| Address::try_from_val(env, &v).ok());
            if env.storage().instance().has(&Key::AllowlistOn) {
                match &to {
                    Some(a) if allowlist(env).contains(a) => {}
                    _ => return Err(Error::NotAllowlisted),
                }
            }
            if is_approve {
                let amount = c.args.get(2).and_then(|v| i128::try_from_val(env, &v).ok()).unwrap_or(i128::MAX);
                if amount >= UNLIMITED_APPROVAL {
                    return Err(Error::UnlimitedApproval);
                }
            }
        }
    }
    charge_limits(env, c)
}

/// Holds transfers of a limited token to the per-transfer and daily limits. `approve` and `burn`
/// of a limited token are refused (they would side-step the limits).
fn charge_limits(env: &Env, c: &ContractContext) -> Result<(), Error> {
    let limit: Option<Limit> = env.storage().instance().get(&Key::Limit(c.contract.clone()));
    let Some(limit) = limit else { return Ok(()) };
    let name = c.fn_name.clone();
    if name == symbol_short!("approve") || name == symbol_short!("burn") || name == Symbol::new(env, "burn_from") {
        return Err(Error::ApproveNotAllowed);
    }
    if name != Symbol::new(env, "transfer") {
        return Ok(());
    }
    let me = env.current_contract_address();
    let Some((from, _, amount)) = transfer_args(env, c) else { return Ok(()) };
    if from != me {
        return Ok(());
    }
    if amount > limit.per_tx {
        return Err(Error::PerTxLimit);
    }
    let day = env.ledger().timestamp() / DAY;
    let key = Key::Spent(c.contract.clone());
    let spent = match env.storage().instance().get::<_, (u64, i128)>(&key) {
        Some((d, n)) if d == day => n,
        _ => 0,
    };
    let total = spent.checked_add(amount).ok_or(Error::DailyLimit)?;
    if total > limit.daily {
        return Err(Error::DailyLimit);
    }
    env.storage().instance().set(&key, &(day, total));
    Ok(())
}

/// sha256("KLYRO_JOINT_V1" || hashes...): the challenge of a joint signature.
pub fn joint_challenge(env: &Env, hashes: &Vec<BytesN<32>>) -> [u8; 32] {
    let mut b = Bytes::from_slice(env, JOINT_DOMAIN);
    for h in hashes.iter() {
        b.append(&Bytes::from(h));
    }
    env.crypto().sha256(&b).to_array()
}

fn verify_webauthn(env: &Env, challenge: &[u8; 32], s: &WebAuthnSignature) -> Result<(), Error> {
    let ad = &s.authenticator_data;
    if ad.len() < 37 {
        return Err(Error::BadAuthenticatorData);
    }
    let rp: BytesN<32> = env.storage().instance().get(&Key::RpIdHash).ok_or(Error::RpIdMismatch)?;
    if ad.slice(0..32) != Bytes::from(rp) {
        return Err(Error::RpIdMismatch);
    }
    let flags = ad.get(32).unwrap_or(0);
    if flags & 0x01 == 0 || flags & 0x04 == 0 {
        return Err(Error::UserNotVerified);
    }

    let cd = &s.client_data_json;
    let mut buf = [0u8; 1024];
    let n = cd.len() as usize;
    if n > buf.len() {
        return Err(Error::ClientDataTooLong);
    }
    cd.copy_into_slice(&mut buf[..n]);
    let json = &buf[..n];
    if !contains(json, br#""type":"webauthn.get""#) {
        return Err(Error::BadClientData);
    }
    let mut needle = [0u8; 13 + 43 + 1];
    needle[..13].copy_from_slice(br#""challenge":""#);
    b64url(challenge, &mut needle[13..56]);
    needle[56] = b'"';
    if !contains(json, &needle) {
        return Err(Error::ChallengeMismatch);
    }

    let mut signed = ad.clone();
    signed.append(&env.crypto().sha256(cd).to_bytes().into());
    let digest = env.crypto().sha256(&signed);
    // Panics (the auth fails) unless the low-S P-256 signature verifies.
    env.crypto().secp256r1_verify(&s.key, &digest, &s.signature);
    Ok(())
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

/// base64url without padding of 32 bytes: exactly 43 characters.
fn b64url(input: &[u8; 32], out: &mut [u8]) {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut o = 0;
    for chunk in input.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        for i in 0..chunk.len() + 1 {
            out[o] = T[(n >> (18 - 6 * i) & 63) as usize];
            o += 1;
        }
    }
}

#[cfg(test)]
mod test;
