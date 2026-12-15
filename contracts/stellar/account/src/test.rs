//! Klyro account tests: real P-256 (WebAuthn-shaped) and Ed25519 signatures against
//! `__check_auth`, plus owner, session and recovery flows.
extern crate std;

use super::*;
use ed25519_dalek::{Signer as _, SigningKey as EdKey};
use p256::ecdsa::{Signature as P256Sig, SigningKey as P256Key};
use rand::rngs::OsRng;
use sha2::{Digest, Sha256};
use soroban_sdk::{
    auth::{Context, ContractContext},
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, IntoVal, Symbol, Val, Vec,
};
use std::format;

const ORIGIN: &str = "http://localhost:5180";

struct Passkey {
    sk: P256Key,
}

impl Passkey {
    fn new() -> Self {
        Passkey { sk: P256Key::random(&mut OsRng) }
    }
    fn public(&self, env: &Env) -> BytesN<65> {
        let p = self.sk.verifying_key().to_encoded_point(false);
        BytesN::from_array(env, p.as_bytes().try_into().unwrap())
    }
    /// A WebAuthn assertion over `payload` (as the challenge), like a browser would produce.
    fn sign(&self, env: &Env, payload: &[u8; 32], o: SignOpts) -> Signature {
        let rp: [u8; 32] = Sha256::digest(o.rp_id.as_bytes()).into();
        let mut ad = std::vec::Vec::from(rp);
        ad.push(o.flags);
        ad.extend_from_slice(&[0, 0, 0, 1]);
        let challenge = b64(o.challenge.unwrap_or(*payload));
        let cd = format!(r#"{{"type":"{}","challenge":"{}","origin":"{}","crossOrigin":false}}"#, o.kind, challenge, ORIGIN);
        let mut msg = ad.clone();
        msg.extend_from_slice(&Sha256::digest(cd.as_bytes()));
        let sig: P256Sig = self.sk.sign(&msg);
        let sig = sig.normalize_s().unwrap_or(sig);
        Signature::Passkey(WebAuthnSignature {
            key: self.public(env),
            authenticator_data: Bytes::from_slice(env, &ad),
            client_data_json: Bytes::from_slice(env, cd.as_bytes()),
            signature: BytesN::from_array(env, &sig.to_bytes().into()),
        })
    }
}

struct SignOpts {
    rp_id: &'static str,
    flags: u8,
    kind: &'static str,
    challenge: Option<[u8; 32]>,
}
impl Default for SignOpts {
    fn default() -> Self {
        SignOpts { rp_id: "localhost", flags: 0x05, kind: "webauthn.get", challenge: None }
    }
}

fn b64(b: [u8; 32]) -> std::string::String {
    let mut out = [0u8; 43];
    super::b64url(&b, &mut out);
    std::string::String::from_utf8(out.to_vec()).unwrap()
}

fn session_sig(env: &Env, key: &EdKey, payload: &[u8; 32]) -> Signature {
    Signature::Session(SessionSignature {
        key: BytesN::from_array(env, &key.verifying_key().to_bytes()),
        signature: BytesN::from_array(env, &key.sign(payload).to_bytes()),
    })
}

fn transfer_ctx(env: &Env, token: &Address, from: &Address, to: &Address, amount: i128) -> Context {
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: Symbol::new(env, "transfer"),
        args: (from.clone(), to.clone(), amount).into_val(env),
    })
}

fn call_ctx(env: &Env, contract: &Address, name: &str, args: Vec<Val>) -> Context {
    Context::Contract(ContractContext { contract: contract.clone(), fn_name: Symbol::new(env, name), args })
}

struct Setup<'a> {
    env: Env,
    owner: Passkey,
    account: Address,
    client: KlyroAccountClient<'a>,
    token: Address,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = 1_800_000_000);
    let owner = Passkey::new();
    let rp: [u8; 32] = Sha256::digest(b"localhost").into();
    let account = env.register(KlyroAccount, (owner.public(&env), BytesN::from_array(&env, &rp)));
    let client = KlyroAccountClient::new(&env, &account);
    let token = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
    Setup { env, owner, account, client, token }
}

/// Runs __check_auth with `sig` over `payload` for `contexts`.
fn check(s: &Setup, payload: [u8; 32], sig: Signature, contexts: Vec<Context>) -> Result<(), Error> {
    let p = BytesN::from_array(&s.env, &payload);
    match s.env.try_invoke_contract_check_auth::<Error>(&s.account, &p, sig.into_val(&s.env), &contexts) {
        Ok(()) => Ok(()),
        Err(Ok(e)) => Err(e),
        Err(Err(_)) => Err(Error::UnknownSigner), // host-level failure (for example a bad signature)
    }
}

/* ---------------------------------------------------------------- passkey */

#[test]
fn passkey_signature_authorizes() {
    let s = setup();
    let to = Address::generate(&s.env);
    let p = [7u8; 32];
    let ctx = vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, &to, 100)];
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &p, SignOpts::default()), ctx), Ok(()));
}

#[test]
fn rejects_bad_webauthn_assertions() {
    let s = setup();
    let p = [9u8; 32];
    let none = Vec::new(&s.env);
    // Wrong challenge, wrong ceremony type, wrong relying party, missing UV, unknown key.
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &p, SignOpts { challenge: Some([1u8; 32]), ..Default::default() }), none.clone()), Err(Error::ChallengeMismatch));
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &p, SignOpts { kind: "webauthn.create", ..Default::default() }), none.clone()), Err(Error::BadClientData));
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &p, SignOpts { rp_id: "evil.example", ..Default::default() }), none.clone()), Err(Error::RpIdMismatch));
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &p, SignOpts { flags: 0x01, ..Default::default() }), none.clone()), Err(Error::UserNotVerified));
    assert_eq!(check(&s, p, Passkey::new().sign(&s.env, &p, SignOpts::default()), none.clone()), Err(Error::UnknownSigner));
    // A registered key with a signature from a different private key fails at secp256r1_verify.
    let mut forged = Passkey::new().sign(&s.env, &p, SignOpts::default());
    if let Signature::Passkey(w) = &mut forged {
        w.key = s.owner.public(&s.env);
    }
    assert!(check(&s, p, forged, none).is_err());
}

#[test]
fn enforces_per_transfer_and_daily_limits() {
    let s = setup();
    s.env.mock_all_auths();
    s.client.set_limit(&s.token, &100, &150);
    let to = Address::generate(&s.env);
    let go = |amount: i128, seed: u8| {
        let p = [seed; 32];
        check(&s, p, s.owner.sign(&s.env, &p, SignOpts::default()), vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, &to, amount)])
    };
    assert_eq!(go(101, 1), Err(Error::PerTxLimit));
    assert_eq!(go(100, 2), Ok(()));
    assert_eq!(s.client.spent_today(&s.token), 100);
    assert_eq!(go(60, 3), Err(Error::DailyLimit));
    // The next UTC day resets the daily total.
    s.env.ledger().with_mut(|l| l.timestamp += 86_400);
    assert_eq!(go(100, 4), Ok(()));
    // approve on a limited token would side-step the limits.
    let p = [5u8; 32];
    let approve = call_ctx(&s.env, &s.token, "approve", (s.account.clone(), to.clone(), 1i128, 100u32).into_val(&s.env));
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &p, SignOpts::default()), vec![&s.env, approve]), Err(Error::ApproveNotAllowed));
}

#[test]
fn validates_owner_settings() {
    let s = setup();
    s.env.mock_all_auths();
    assert_eq!(s.client.try_set_limit(&s.token, &200, &100), Err(Ok(Error::InvalidLimit)));
    assert_eq!(s.client.try_remove_passkey(&s.owner.public(&s.env)), Err(Ok(Error::LastPasskey)));
    let second = Passkey::new().public(&s.env);
    s.client.add_passkey(&second);
    assert_eq!(s.client.try_add_passkey(&second), Err(Ok(Error::PasskeyExists)));
    assert_eq!(s.client.passkeys().len(), 2);
    let mut compressed = [2u8; 65];
    compressed[0] = 2;
    assert_eq!(s.client.try_add_passkey(&BytesN::from_array(&s.env, &compressed)), Err(Ok(Error::InvalidPublicKey)));
}

#[test]
fn owner_actions_need_the_accounts_own_authorization() {
    let s = setup();
    // No mocked auth: set_limit must fail without the account's signature.
    assert!(s.client.try_set_limit(&s.token, &1, &1).is_err());
}

/* ---------------------------------------------------------------- sessions */

#[test]
fn session_key_sends_within_its_limits_only() {
    let s = setup();
    s.env.mock_all_auths();
    let app = EdKey::generate(&mut OsRng);
    let key = BytesN::from_array(&s.env, &app.verifying_key().to_bytes());
    let now = s.env.ledger().timestamp();
    s.client.create_session(&key, &s.token, &50, &(now + 3600), &None);
    let to = Address::generate(&s.env);
    let send = |amount: i128, seed: u8| {
        let p = [seed; 32];
        check(&s, p, session_sig(&s.env, &app, &p), vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, &to, amount)])
    };
    assert_eq!(send(30, 1), Ok(()));
    assert_eq!(send(25, 2), Err(Error::SessionLimit));
    assert_eq!(s.client.session(&key).unwrap().spent, 30);
    // A session can never manage the account or touch another token.
    let p = [3u8; 32];
    let manage = call_ctx(&s.env, &s.account, "add_passkey", (Passkey::new().public(&s.env),).into_val(&s.env));
    assert_eq!(check(&s, p, session_sig(&s.env, &app, &p), vec![&s.env, manage]), Err(Error::SessionNotAllowed));
    let other = s.env.register_stellar_asset_contract_v2(Address::generate(&s.env)).address();
    assert_eq!(check(&s, p, session_sig(&s.env, &app, &p), vec![&s.env, transfer_ctx(&s.env, &other, &s.account, &to, 1)]), Err(Error::SessionNotAllowed));
    // A signature from another Ed25519 key under this session's public key fails.
    let mut forged = session_sig(&s.env, &EdKey::generate(&mut OsRng), &p);
    if let Signature::Session(x) = &mut forged {
        x.key = key.clone();
    }
    assert!(check(&s, p, forged, vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, &to, 1)]).is_err());
}

#[test]
fn session_recipient_expiry_revocation_and_account_limits() {
    let s = setup();
    s.env.mock_all_auths();
    s.client.set_limit(&s.token, &10, &1_000);
    let app = EdKey::generate(&mut OsRng);
    let key = BytesN::from_array(&s.env, &app.verifying_key().to_bytes());
    let merchant = Address::generate(&s.env);
    let now = s.env.ledger().timestamp();
    s.client.create_session(&key, &s.token, &500, &(now + 60), &Some(merchant.clone()));
    let send = |to: &Address, amount: i128, seed: u8| {
        let p = [seed; 32];
        check(&s, p, session_sig(&s.env, &app, &p), vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, to, amount)])
    };
    assert_eq!(send(&Address::generate(&s.env), 5, 1), Err(Error::RecipientNotAllowed));
    assert_eq!(send(&merchant, 11, 2), Err(Error::PerTxLimit)); // the account's own limit still applies
    assert_eq!(send(&merchant, 10, 3), Ok(()));
    s.env.ledger().with_mut(|l| l.timestamp += 61);
    assert_eq!(send(&merchant, 1, 4), Err(Error::SessionExpired));
    // Revoked sessions are gone.
    s.client.create_session(&key, &s.token, &500, &(s.env.ledger().timestamp() + 60), &None);
    s.client.revoke_session(&key);
    assert_eq!(send(&merchant, 1, 5), Err(Error::UnknownSigner));
    // Creation is validated.
    let t = s.env.ledger().timestamp();
    assert_eq!(s.client.try_create_session(&key, &s.token, &1, &(t + MAX_SESSION_SECS + 1), &None), Err(Ok(Error::InvalidSession)));
    assert_eq!(s.client.try_create_session(&key, &s.token, &0, &(t + 60), &None), Err(Ok(Error::InvalidSession)));
}

/* ---------------------------------------------------------------- recovery */

#[test]
fn guardian_recovery_rotates_the_passkey_and_voids_sessions() {
    let s = setup();
    s.env.mock_all_auths();
    let g = [Address::generate(&s.env), Address::generate(&s.env), Address::generate(&s.env)];
    assert_eq!(s.client.try_set_recovery(&vec![&s.env, g[0].clone()], &2, &600), Err(Ok(Error::InvalidRecoveryConfig)));
    assert_eq!(s.client.try_set_recovery(&vec![&s.env, g[0].clone()], &1, &60), Err(Ok(Error::InvalidRecoveryConfig)));
    s.client.set_recovery(&vec![&s.env, g[0].clone(), g[1].clone(), g[2].clone()], &2, &600);

    let app = EdKey::generate(&mut OsRng);
    let skey = BytesN::from_array(&s.env, &app.verifying_key().to_bytes());
    s.client.create_session(&skey, &s.token, &100, &(s.env.ledger().timestamp() + 86_400), &None);

    let fresh = Passkey::new();
    let stranger = Address::generate(&s.env);
    assert_eq!(s.client.try_approve_recovery(&stranger, &fresh.public(&s.env)), Err(Ok(Error::NotGuardian)));
    s.client.approve_recovery(&g[0], &fresh.public(&s.env));
    assert_eq!(s.client.try_approve_recovery(&g[0], &fresh.public(&s.env)), Err(Ok(Error::AlreadyApproved)));
    assert_eq!(s.client.try_execute_recovery(), Err(Ok(Error::ThresholdNotMet)));
    s.client.approve_recovery(&g[2], &fresh.public(&s.env));
    assert_eq!(s.client.try_execute_recovery(), Err(Ok(Error::TimelockActive)));
    s.env.ledger().with_mut(|l| l.timestamp += 600);
    s.client.execute_recovery();
    assert_eq!(s.client.passkeys(), vec![&s.env, fresh.public(&s.env)]);

    // The old passkey and the old session no longer authorize anything; the new passkey does.
    let to = Address::generate(&s.env);
    let p = [4u8; 32];
    let ctx = vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, &to, 1)];
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &p, SignOpts::default()), ctx.clone()), Err(Error::UnknownSigner));
    assert_eq!(check(&s, p, session_sig(&s.env, &app, &p), ctx.clone()), Err(Error::SessionRevoked));
    assert_eq!(check(&s, p, fresh.sign(&s.env, &p, SignOpts::default()), ctx), Ok(()));
}

#[test]
fn owner_can_cancel_and_reconfiguring_voids_a_pending_recovery() {
    let s = setup();
    s.env.mock_all_auths();
    let g = Address::generate(&s.env);
    s.client.set_recovery(&vec![&s.env, g.clone()], &1, &600);
    s.client.approve_recovery(&g, &Passkey::new().public(&s.env));
    assert!(s.client.recovery().is_some());
    s.client.cancel_recovery();
    assert_eq!(s.client.try_execute_recovery(), Err(Ok(Error::NoRecovery)));
    s.client.approve_recovery(&g, &Passkey::new().public(&s.env));
    s.client.set_recovery(&vec![&s.env, g.clone()], &1, &600);
    assert!(s.client.recovery().is_none());
}

/* ---------------------------------------------------------------- real token transfer */

#[test]
fn moves_real_tokens_from_the_account() {
    let s = setup();
    s.env.mock_all_auths();
    StellarAssetClient::new(&s.env, &s.token).mint(&s.account, &1_000);
    let to = Address::generate(&s.env);
    let t = TokenClient::new(&s.env, &s.token);
    t.transfer(&s.account, &to, &250);
    assert_eq!((t.balance(&s.account), t.balance(&to)), (750, 250));
}

/* ---------------------------------------------------------------- security controls */

fn transfer_call(env: &Env, token: &Address, from: &Address, to: &Address, amount: i128) -> Call {
    Call { contract: token.clone(), func: Symbol::new(env, "transfer"), args: (from.clone(), to.clone(), amount).into_val(env) }
}

#[test]
fn allowlist_restricts_recipients_and_spenders() {
    let s = setup();
    s.env.mock_all_auths();
    let friend = Address::generate(&s.env);
    let stranger = Address::generate(&s.env);
    s.client.allow(&friend);
    s.client.set_allowlist(&true);
    assert!(s.client.allowlist_on());
    let go = |to: &Address, seed: u8| {
        let p = [seed; 32];
        check(&s, p, s.owner.sign(&s.env, &p, SignOpts::default()), vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, to, 10)])
    };
    assert_eq!(go(&friend, 1), Ok(()));
    assert_eq!(go(&stranger, 2), Err(Error::NotAllowlisted));
    let p = [3u8; 32];
    let approve = call_ctx(&s.env, &s.token, "approve", (s.account.clone(), stranger.clone(), 5i128, 100u32).into_val(&s.env));
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &p, SignOpts::default()), vec![&s.env, approve]), Err(Error::NotAllowlisted));
    // A session key is held to the allowlist too.
    let app = EdKey::generate(&mut OsRng);
    let skey = BytesN::from_array(&s.env, &app.verifying_key().to_bytes());
    s.client.create_session(&skey, &s.token, &100, &(s.env.ledger().timestamp() + 3600), &None);
    let p = [4u8; 32];
    assert_eq!(check(&s, p, session_sig(&s.env, &app, &p), vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, &stranger, 10)]), Err(Error::NotAllowlisted));
    s.client.disallow(&friend);
    assert_eq!(go(&friend, 5), Err(Error::NotAllowlisted));
    s.client.set_allowlist(&false);
    assert_eq!(go(&stranger, 6), Ok(()));
}

#[test]
fn unlimited_approvals_are_refused() {
    let s = setup();
    let spender = Address::generate(&s.env);
    let approve = |amount: i128, seed: u8| {
        let p = [seed; 32];
        let c = call_ctx(&s.env, &s.token, "approve", (s.account.clone(), spender.clone(), amount, 100u32).into_val(&s.env));
        check(&s, p, s.owner.sign(&s.env, &p, SignOpts::default()), vec![&s.env, c])
    };
    assert_eq!(approve(i128::MAX, 1), Err(Error::UnlimitedApproval));
    assert_eq!(approve(UNLIMITED_APPROVAL, 2), Err(Error::UnlimitedApproval));
    assert_eq!(approve(1_000, 3), Ok(()));
}

#[test]
fn emergency_lock_stops_outgoing_calls_and_sessions_until_the_owner_unlocks() {
    let s = setup();
    s.env.mock_all_auths();
    let g = Address::generate(&s.env);
    s.client.set_recovery(&vec![&s.env, g.clone()], &1, &600);
    let app = EdKey::generate(&mut OsRng);
    let skey = BytesN::from_array(&s.env, &app.verifying_key().to_bytes());
    s.client.create_session(&skey, &s.token, &100, &(s.env.ledger().timestamp() + 3600), &None);
    let to = Address::generate(&s.env);

    assert_eq!(s.client.try_guardian_lock(&Address::generate(&s.env)), Err(Ok(Error::NotGuardian)));
    s.client.guardian_lock(&g);
    assert_eq!(s.client.lock_state().unwrap().by, g);

    let p = [1u8; 32];
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &p, SignOpts::default()), vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, &to, 1)]), Err(Error::Locked));
    let p = [2u8; 32];
    assert_eq!(check(&s, p, session_sig(&s.env, &app, &p), vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, &to, 1)]), Err(Error::Locked));
    // The owner can still change the account's own settings, including unlocking.
    let p = [3u8; 32];
    let unlock = call_ctx(&s.env, &s.account, "unlock", Vec::new(&s.env));
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &p, SignOpts::default()), vec![&s.env, unlock]), Ok(()));
    // A batch is refused while locked.
    StellarAssetClient::new(&s.env, &s.token).mint(&s.account, &100);
    assert_eq!(s.client.try_execute(&vec![&s.env, transfer_call(&s.env, &s.token, &s.account, &to, 1)]), Err(Ok(Error::Locked)));

    s.client.unlock();
    assert!(s.client.lock_state().is_none());
    let p = [4u8; 32];
    assert_eq!(check(&s, p, session_sig(&s.env, &app, &p), vec![&s.env, transfer_ctx(&s.env, &s.token, &s.account, &to, 1)]), Ok(()));
    s.client.lock();
    assert_eq!(s.client.lock_state().unwrap().by, s.account);
}

#[test]
fn batch_runs_every_call_under_the_same_rules() {
    let s = setup();
    s.env.mock_all_auths();
    StellarAssetClient::new(&s.env, &s.token).mint(&s.account, &1_000);
    let t = TokenClient::new(&s.env, &s.token);
    let (a, b) = (Address::generate(&s.env), Address::generate(&s.env));
    s.client.execute(&vec![&s.env, transfer_call(&s.env, &s.token, &s.account, &a, 30), transfer_call(&s.env, &s.token, &s.account, &b, 20)]);
    assert_eq!((t.balance(&a), t.balance(&b), t.balance(&s.account)), (30, 20, 950));

    // Limits apply to each call in the batch, and a refused call undoes the whole batch.
    s.client.set_limit(&s.token, &100, &150);
    let r = s.client.try_execute(&vec![&s.env, transfer_call(&s.env, &s.token, &s.account, &a, 90), transfer_call(&s.env, &s.token, &s.account, &b, 90)]);
    assert_eq!(r, Err(Ok(Error::DailyLimit)));
    assert_eq!(t.balance(&s.account), 950);
    assert_eq!(s.client.try_execute(&vec![&s.env, transfer_call(&s.env, &s.token, &s.account, &a, 101)]), Err(Ok(Error::PerTxLimit)));

    // No calls back into the account, no empty or oversized batches.
    let self_call = Call { contract: s.account.clone(), func: Symbol::new(&s.env, "unlock"), args: Vec::new(&s.env) };
    assert_eq!(s.client.try_execute(&vec![&s.env, self_call]), Err(Ok(Error::BadBatch)));
    assert_eq!(s.client.try_execute(&Vec::new(&s.env)), Err(Ok(Error::BadBatch)));
    let mut many = Vec::new(&s.env);
    for _ in 0..=MAX_BATCH {
        many.push_back(transfer_call(&s.env, &s.token, &s.account, &a, 1));
    }
    assert_eq!(s.client.try_execute(&many), Err(Ok(Error::BadBatch)));
}

#[test]
fn joint_signature_covers_this_payload_and_the_other_accounts() {
    let s = setup();
    let p = [3u8; 32];
    let other = [4u8; 32];
    let third = [8u8; 32];
    let none = Vec::new(&s.env);
    let joint = |challenge: [u8; 32], hashes: &[[u8; 32]], index: u32| {
        let Signature::Passkey(w) = s.owner.sign(&s.env, &p, SignOpts { challenge: Some(challenge), ..Default::default() }) else { unreachable!() };
        let mut v = Vec::new(&s.env);
        for h in hashes {
            v.push_back(BytesN::from_array(&s.env, h));
        }
        Signature::Joint(JointSignature { passkey: w, hashes: v, index })
    };
    let challenge = |hs: &[[u8; 32]]| -> [u8; 32] {
        let mut pre = std::vec::Vec::from(&JOINT_DOMAIN[..]);
        for h in hs {
            pre.extend_from_slice(h);
        }
        Sha256::digest(&pre).into()
    };
    let c = challenge(&[p, other]);
    assert_eq!(check(&s, p, joint(c, &[p, other], 0), none.clone()), Ok(()));
    // Any position, and more than two accounts (a chain added later).
    let c3 = challenge(&[other, third, p]);
    assert_eq!(check(&s, p, joint(c3, &[other, third, p], 2), none.clone()), Ok(()));
    // Its own hash must be at `index`; the list must match what was signed.
    assert_eq!(check(&s, p, joint(c, &[p, other], 1), none.clone()), Err(Error::ChallengeMismatch));
    assert_eq!(check(&s, p, joint(c, &[p, [5u8; 32]], 0), none.clone()), Err(Error::ChallengeMismatch));
    assert_eq!(check(&s, [6u8; 32], joint(c, &[p, other], 0), none.clone()), Err(Error::ChallengeMismatch));
    assert_eq!(check(&s, p, joint(challenge(&[p]), &[p], 0), none.clone()), Err(Error::ChallengeMismatch));
    // A plain assertion over the joint challenge is not one over this payload.
    assert_eq!(check(&s, p, s.owner.sign(&s.env, &c, SignOpts::default()), none), Err(Error::ChallengeMismatch));
}

#[test]
fn one_guardian_cannot_restart_a_recovery_that_is_already_counting_down() {
    let s = setup();
    s.env.mock_all_auths();
    let g = [Address::generate(&s.env), Address::generate(&s.env), Address::generate(&s.env)];
    s.client.set_recovery(&vec![&s.env, g[0].clone(), g[1].clone(), g[2].clone()], &2, &600);
    let honest = Passkey::new().public(&s.env);
    let other = Passkey::new().public(&s.env);
    // Before the threshold a different key starts over, as before.
    s.client.approve_recovery(&g[0], &honest);
    s.client.approve_recovery(&g[1], &other);
    assert_eq!(s.client.recovery().unwrap().approvals.len(), 1);
    // After it, the countdown cannot be reset by proposing another key.
    s.client.approve_recovery(&g[2], &other);
    let at = s.client.recovery().unwrap().executable_at;
    assert!(at > 0);
    assert_eq!(s.client.try_approve_recovery(&g[0], &honest), Err(Ok(Error::RecoveryPending)));
    assert_eq!(s.client.recovery().unwrap().executable_at, at);
    // The owner can still cancel it.
    s.client.cancel_recovery();
    assert!(s.client.recovery().is_none());
}

#[test]
fn an_upgrade_waits_and_a_guardian_can_stop_it() {
    let s = setup();
    s.env.mock_all_auths();
    let g = Address::generate(&s.env);
    s.client.set_recovery(&vec![&s.env, g.clone()], &1, &600);
    let hash = BytesN::from_array(&s.env, &[7u8; 32]);
    // Nothing was announced: refused.
    assert_eq!(s.client.try_upgrade(&hash), Err(Ok(Error::NoPendingUpgrade)));
    s.client.propose_upgrade(&hash);
    assert_eq!(s.client.pending_upgrade().unwrap().0, hash);
    // Not before the wait is over, and not for a different hash.
    assert_eq!(s.client.try_upgrade(&hash), Err(Ok(Error::UpgradeNotReady)));
    s.env.ledger().with_mut(|l| l.timestamp += UPGRADE_DELAY_SECS);
    assert_eq!(s.client.try_upgrade(&BytesN::from_array(&s.env, &[8u8; 32])), Err(Ok(Error::NoPendingUpgrade)));
    // A guardian stops it; a stranger cannot.
    assert_eq!(s.client.try_guardian_cancel_upgrade(&Address::generate(&s.env)), Err(Ok(Error::NotGuardian)));
    s.client.guardian_cancel_upgrade(&g);
    assert!(s.client.pending_upgrade().is_none());
    assert_eq!(s.client.try_upgrade(&hash), Err(Ok(Error::NoPendingUpgrade)));
    // The owner can cancel its own announcement too.
    s.client.propose_upgrade(&hash);
    s.client.cancel_upgrade();
    assert!(s.client.pending_upgrade().is_none());
}
