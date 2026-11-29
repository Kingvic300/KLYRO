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
#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    symbol_short, Address, Bytes, BytesN, Env, Symbol, TryFromVal, Vec,
};

/// Longest a session key may live, in seconds.
pub const MAX_SESSION_SECS: u64 = 30 * 86_400;
pub const MAX_PASSKEYS: u32 = 5;
pub const MAX_GUARDIANS: u32 = 7;
pub const MIN_TIMELOCK_SECS: u64 = 600;
pub const MAX_TIMELOCK_SECS: u64 = 30 * 86_400;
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

#[contracttype]
#[derive(Clone)]
pub enum Signature {
    Passkey(WebAuthnSignature),
    Session(SessionSignature),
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
        Ok(())
    }

    pub fn remove_limit(env: Env, token: Address) {
        env.current_contract_address().require_auth();
        env.storage().instance().remove(&Key::Limit(token));
        bump(&env);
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
        Ok(())
    }

    pub fn revoke_session(env: Env, key: BytesN<32>) {
        env.current_contract_address().require_auth();
        env.storage().persistent().remove(&Key::Session(key));
        bump(&env);
    }

    pub fn cancel_recovery(env: Env) {
        env.current_contract_address().require_auth();
        env.storage().instance().remove(&Key::Recovery);
        bump(&env);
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
            _ => Recovery { new_key, approvals: Vec::new(&env), executable_at: 0 },
        };
        if r.approvals.contains(&guardian) {
            return Err(Error::AlreadyApproved);
        }
        r.approvals.push_back(guardian);
        if r.executable_at == 0 && r.approvals.len() >= cfg.threshold {
            r.executable_at = env.ledger().timestamp() + cfg.timelock_secs;
        }
        env.storage().instance().set(&Key::Recovery, &r);
        bump(&env);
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
}

/* ---------------------------------------------------------------- authorization */

#[contractimpl]
impl CustomAccountInterface for KlyroAccount {
    type Signature = Signature;
    type Error = Error;

    fn __check_auth(env: Env, payload: Hash<32>, signature: Signature, contexts: Vec<Context>) -> Result<(), Error> {
        bump(&env);
        match signature {
            Signature::Passkey(s) => {
                if !passkeys(&env).contains(&s.key) {
                    return Err(Error::UnknownSigner);
                }
                verify_webauthn(&env, &payload, &s)?;
                for ctx in contexts.iter() {
                    if let Context::Contract(c) = ctx {
                        charge_limits(&env, &c)?;
                    }
                }
                Ok(())
            }
            Signature::Session(s) => {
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
                    charge_limits(&env, &c)?;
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

fn verify_webauthn(env: &Env, payload: &Hash<32>, s: &WebAuthnSignature) -> Result<(), Error> {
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
    b64url(&payload.to_array(), &mut needle[13..56]);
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
