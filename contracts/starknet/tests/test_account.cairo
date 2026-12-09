use klyro_starknet::factory::{IKlyroFactoryDispatcher, IKlyroFactoryDispatcherTrait};
use klyro_starknet::mock_token::{IMockTokenDispatcher, IMockTokenDispatcherTrait};
use klyro_starknet::webauthn::{b64url_32, contains, verify};
use klyro_starknet::{IKlyroAccountDispatcher, IKlyroAccountDispatcherTrait, IKlyroAccountSafeDispatcher, IKlyroAccountSafeDispatcherTrait, WebAuthnSignature};
use snforge_std::{ContractClassTrait, DeclareResultTrait, declare, start_cheat_block_timestamp_global, start_cheat_caller_address, stop_cheat_caller_address};
use starknet::ContractAddress;
use starknet::account::Call;
use super::vectors;

fn bytes(a: Array<u8>) -> ByteArray {
    let mut out: ByteArray = "";
    for b in a {
        out.append_byte(b);
    };
    out
}

/// A vector signed by the first passkey (or the second with `two`).
fn signed(v: (felt252, Array<u8>, Array<u8>, u256, u256), two: bool) -> (felt252, WebAuthnSignature) {
    let (h, ad, cd, r, s) = v;
    let (x, y) = if two { (vectors::PK2_X, vectors::PK2_Y) } else { (vectors::PK_X, vectors::PK_Y) };
    (h, WebAuthnSignature { x, y, authenticator_data: bytes(ad), client_data_json: bytes(cd), r, s })
}
fn sig(v: (felt252, Array<u8>, Array<u8>, u256, u256)) -> WebAuthnSignature {
    let (_, s) = signed(v, false);
    s
}
fn sig2(v: (felt252, Array<u8>, Array<u8>, u256, u256)) -> WebAuthnSignature {
    let (_, s) = signed(v, true);
    s
}

fn addr(v: felt252) -> ContractAddress {
    v.try_into().unwrap()
}

fn u256_cd(v: u256) -> Array<felt252> {
    array![v.low.into(), v.high.into()]
}

fn transfer(amount: u256) -> Array<Call> {
    let mut cd = array![0x999];
    cd.append_span(u256_cd(amount).span());
    array![Call { to: addr(0x5678), selector: selector!("transfer"), calldata: cd.span() }]
}

fn self_call(sel: felt252, cd: Array<felt252>) -> Array<Call> {
    array![Call { to: addr(0x1234), selector: sel, calldata: cd.span() }]
}

fn key_cd(x: u256, y: u256) -> Array<felt252> {
    let mut cd = u256_cd(x);
    cd.append_span(u256_cd(y).span());
    cd
}

fn setup() -> (IKlyroAccountDispatcher, IKlyroAccountSafeDispatcher, IMockTokenDispatcher) {
    let mut calldata = array![];
    Serde::serialize(@vectors::PK_X, ref calldata);
    Serde::serialize(@vectors::PK_Y, ref calldata);
    Serde::serialize(@vectors::RP_ID_HASH, ref calldata);
    let (account, _) = declare("KlyroAccount").unwrap().contract_class().deploy_at(@calldata, addr(0x1234)).unwrap();
    let (token, _) = declare("MockToken").unwrap().contract_class().deploy_at(@array![], addr(0x5678)).unwrap();
    let t = IMockTokenDispatcher { contract_address: token };
    t.mint(account, 1000);
    (IKlyroAccountDispatcher { contract_address: account }, IKlyroAccountSafeDispatcher { contract_address: account }, t)
}

fn err(r: Array<felt252>) -> felt252 {
    *r.at(0)
}

#[test]
fn base64url_and_search() {
    assert(b64url_32(0) == "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", 'b64 zero');
    assert(b64url_32(0xfbff000000000000000000000000000000000000000000000000000000000001) == "-_8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE", 'b64 url alphabet');
    assert(contains(@"abc\"challenge\":\"x\"", @"\"challenge\":\"x\""), 'contains');
    assert(!contains(@"abc", @"abcd"), 'longer needle');
}

#[test]
fn verifies_real_webauthn_assertions_and_rejects_tampering() {
    let (h, s) = signed(vectors::transfer_100(), false);
    assert(verify(h.into(), @s, vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH), 'valid assertion');
    assert(!verify(h.into() + 1, @s, vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH), 'other challenge');
    assert(!verify(h.into(), @s, vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH + 1), 'other relying party');
    assert(!verify(h.into(), @s, vectors::PK2_X, vectors::PK2_Y, vectors::RP_ID_HASH), 'other key');
    let mut bad = s.clone();
    bad.r = bad.r + 1;
    assert(!verify(h.into(), @bad, vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH), 'forged signature');
    let (_, other) = signed(vectors::lock(), false);
    assert(!verify(h.into(), @other, vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH), 'signature for other calls');
}

/// The whole life of an account: payments, every rule, sessions, devices and guardian recovery.
#[test]
#[feature("safe_dispatcher")]
fn the_account_and_its_rules() {
    let (acct, safe, token) = setup();
    let bob = addr(0x999);
    let me = addr(0x1234);

    // A passkey-signed transfer; the account computes the same hash the passkey signed.
    let (h, s) = signed(vectors::transfer_100(), false);
    assert(acct.signing_hash(transfer(100), 0, 1000) == h, 'hash matches off-chain');
    acct.execute_signed(transfer(100), 0, 1000, s.clone());
    assert(token.balance_of(bob) == 100, 'transfer ran');
    assert(acct.get_nonce() == 1, 'nonce bumped');
    assert(err(safe.execute_signed(transfer(100), 0, 1000, s.clone()).unwrap_err()) == 'klyro: bad nonce', 'replay refused');
    assert(err(safe.execute_signed(transfer(100), 1, 1000, sig(vectors::lock())).unwrap_err()) == 'klyro: bad signature', 'forgery refused');
    // Signed by a key that is not on the account.
    assert(err(safe.execute_signed(transfer(100), 1, 1000, sig2(vectors::transfer_100())).unwrap_err()) == 'klyro: not a signer', 'stranger refused');
    // Settings can't be called directly, only through a signed self-call.
    assert(err(safe.lock().unwrap_err()) == 'klyro: only the account', 'direct call refused');

    // Limits: 100 per transfer, 150 a day.
    let mut lim = array![0x5678];
    lim.append_span(u256_cd(100).span());
    lim.append_span(u256_cd(150).span());
    acct.execute_signed(self_call(selector!("set_limit"), lim), 1, 1000, sig(vectors::set_limit()));
    let (per_tx, daily) = acct.get_limit(addr(0x5678));
    assert(per_tx == 100 && daily == 150, 'limit set');
    acct.execute_signed(transfer(100), 2, 1000, sig(vectors::transfer_100_again()));
    assert(acct.spent_today(addr(0x5678)) == 100, 'spent tracked');
    assert(err(safe.execute_signed(transfer(60), 3, 1000, sig(vectors::transfer_60())).unwrap_err()) == 'klyro: daily limit', 'over the day');
    assert(acct.get_nonce() == 3, 'refusal kept the nonce');

    // Emergency lock: outgoing calls refused until the owner unlocks.
    acct.execute_signed(self_call(selector!("lock"), array![]), 3, 1000, sig(vectors::lock()));
    assert(acct.is_locked(), 'locked');
    assert(err(safe.execute_signed(transfer(1), 4, 1000, sig(vectors::transfer_1_locked())).unwrap_err()) == 'klyro: locked', 'locked refuses');
    acct.execute_signed(self_call(selector!("unlock"), array![]), 4, 1000, sig(vectors::unlock()));
    assert(!acct.is_locked(), 'unlocked');

    // No approval of 2^100 or more.
    let mut ap = array![0x999];
    ap.append_span(u256_cd(0x10000000000000000000000000).span());
    let r = safe.execute_signed(array![Call { to: addr(0x6789), selector: selector!("approve"), calldata: ap.span() }], 5, 1000, sig(vectors::approve_unlimited()));
    assert(err(r.unwrap_err()) == 'klyro: unlimited approval', 'unlimited refused');

    // Allowlist: on, Bob refused, Bob allowed, Bob paid.
    acct.execute_signed(self_call(selector!("set_allowlist"), array![1]), 5, 1000, sig(vectors::allowlist_on()));
    assert(err(safe.execute_signed(transfer(10), 6, 1000, sig(vectors::transfer_10_blocked())).unwrap_err()) == 'klyro: not on allowlist', 'not allowed');
    acct.execute_signed(self_call(selector!("allow"), array![0x999]), 6, 1000, sig(vectors::allow_bob()));
    assert(acct.get_allowlist() == array![bob], 'allowlist');
    acct.execute_signed(transfer(10), 7, 1000, sig(vectors::transfer_10()));
    assert(token.balance_of(bob) == 210, 'allowed transfer ran');

    // A settings change can't share a batch with a payment.
    let mut mixed = transfer(1);
    mixed.append(Call { to: me, selector: selector!("unlock"), calldata: array![].span() });
    assert(err(safe.execute_signed(mixed, 8, 1000, sig(vectors::transfer_10())).unwrap_err()) == 'klyro: bad batch', 'mixed batch refused');

    // Session key: 30 of the token, to Bob only, until t=5000.
    acct.execute_signed(self_call(selector!("create_session"), array![vectors::SESSION_KEY, 0x5678, 30, 0, 5000, 0x999]), 8, 1000, sig(vectors::create_session()));
    let (h, r, s) = vectors::session_20();
    assert(acct.session_hash(vectors::SESSION_KEY, bob, 20, 1000) == h, 'session hash matches');
    acct.execute_session(vectors::SESSION_KEY, bob, 20, 1000, r, s);
    assert(token.balance_of(bob) == 230, 'session paid');
    assert(err(safe.execute_session(vectors::SESSION_KEY, bob, 20, 1000, r, s).unwrap_err()) == 'klyro: session limit', 'session replay or over cap');
    let (_, r2, s2) = vectors::session_20_again();
    assert(err(safe.execute_session(vectors::SESSION_KEY, bob, 20, 1000, r2, s2).unwrap_err()) == 'klyro: session limit', 'over the session cap');
    assert(err(safe.execute_session(vectors::SESSION_KEY, addr(0x111), 5, 1000, r2, s2).unwrap_err()) == 'klyro: session recipient', 'session recipient fixed');

    // A second device; it removes the first.
    acct.execute_signed(self_call(selector!("add_passkey"), key_cd(vectors::PK2_X, vectors::PK2_Y)), 9, 1000, sig(vectors::add_passkey()));
    assert(acct.get_passkeys().len() == 2, 'two passkeys');
    acct.execute_signed(self_call(selector!("remove_passkey"), key_cd(vectors::PK_X, vectors::PK_Y)), 10, 1000, sig2(vectors::remove_passkey_1()));
    assert(acct.get_passkeys() == array![(vectors::PK2_X, vectors::PK2_Y)], 'first removed');

    // Guardian recovery back to the first key: 1 of 1, 600 s timelock.
    acct.execute_signed(self_call(selector!("set_recovery"), array![1, 0x777, 1, 600]), 11, 1000, sig2(vectors::set_recovery()));
    let guardian = addr(0x777);
    assert(err(safe.approve_recovery(vectors::PK_X, vectors::PK_Y).unwrap_err()) == 'klyro: not a guardian', 'only guardians');
    start_cheat_caller_address(me, guardian);
    acct.guardian_lock();
    assert(acct.is_locked(), 'guardian locked');
    acct.approve_recovery(vectors::PK_X, vectors::PK_Y);
    stop_cheat_caller_address(me);
    let rec = acct.get_recovery();
    assert(rec.active && rec.approvals == array![guardian] && rec.executable_at == 600, 'recovery pending');
    assert(err(safe.execute_recovery().unwrap_err()) == 'klyro: timelock active', 'timelock holds');
    start_cheat_block_timestamp_global(600);
    acct.execute_recovery();
    assert(acct.get_passkeys() == array![(vectors::PK_X, vectors::PK_Y)], 'recovered to the new key');
    assert(acct.session_epoch() == 1, 'sessions voided');
    assert(!acct.get_recovery().active, 'recovery done');
    // The old device (key 2) is gone; the account is still locked by the guardian.
    assert(err(safe.execute_signed(transfer(1), 12, 1000, sig2(vectors::transfer_1_old_key())).unwrap_err()) == 'klyro: not a signer', 'old key gone');
    let (_, r3, s3) = vectors::session_20_again();
    assert(err(safe.execute_session(vectors::SESSION_KEY, bob, 5, 1000, r3, s3).unwrap_err()) == 'klyro: session voided', 'session voided');
}

#[test]
#[feature("safe_dispatcher")]
fn simulate_runs_the_rules_and_never_keeps_anything() {
    let (acct, safe, token) = setup();
    let r = safe.simulate(transfer(100)).unwrap_err();
    assert(err(r) == 'klyro: simulated', 'dry run ok');
    assert(token.balance_of(addr(0x999)) == 0, 'nothing kept');
    let r = safe.simulate(transfer(5000)).unwrap_err();
    assert(err(r) != 'klyro: simulated', 'dry run reports the failure');
    assert(acct.get_nonce() == 0, 'nonce untouched');
}

/// Starknet's address formula: pedersen chain over (prefix, deployer, salt, class, hash(calldata)), mod 2^251 - 256.
fn hash_on_elements(xs: Span<felt252>) -> felt252 {
    let mut h = 0;
    for x in xs {
        h = core::pedersen::pedersen(h, *x);
    };
    core::pedersen::pedersen(h, xs.len().into())
}

#[test]
fn factory_deploys_at_the_predicted_address() {
    let account_class = declare("KlyroAccount").unwrap().contract_class();
    let class_hash: felt252 = (*account_class.class_hash).into();
    let (f, _) = declare("KlyroFactory").unwrap().contract_class().deploy(@array![class_hash, 0x42]).unwrap();
    let factory = IKlyroFactoryDispatcher { contract_address: f };
    let mut calldata = array![];
    Serde::serialize(@vectors::PK_X, ref calldata);
    Serde::serialize(@vectors::PK_Y, ref calldata);
    Serde::serialize(@vectors::RP_ID_HASH, ref calldata);
    let salt = factory.salt(vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH);
    let f_felt: felt252 = f.into();
    let raw: u256 = hash_on_elements(array!['STARKNET_CONTRACT_ADDRESS', f_felt, salt, class_hash, hash_on_elements(calldata.span())].span()).into();
    let bound: u256 = 0x800000000000000000000000000000000000000000000000000000000000000 - 256;
    let predicted: felt252 = (raw % bound).try_into().unwrap();
    let deployed = factory.deploy(vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH);
    let deployed_felt: felt252 = deployed.into();
    assert(deployed_felt == predicted, 'predicted address');
    let acct = IKlyroAccountDispatcher { contract_address: deployed };
    assert(acct.get_passkeys() == array![(vectors::PK_X, vectors::PK_Y)], 'owned by the passkey');
    assert(acct.get_rp_id_hash() == vectors::RP_ID_HASH, 'bound to the relying party');
    assert(factory.latest_class() == *account_class.class_hash, 'latest class');
}

/// One passkey confirmation for the wallet's Stellar and Starknet accounts at once.
#[test]
#[feature("safe_dispatcher")]
fn a_joint_signature_authorizes_exactly_its_own_part() {
    let (acct, safe, token) = setup();
    let (h, s) = signed(vectors::joint_transfer_10(), false);
    let hashes = array![vectors::JOINT_STELLAR, h.into()];
    // Wrong index, a changed list, or the assertion used alone: refused.
    assert(err(safe.execute_joint(transfer(10), 0, 1000, s.clone(), hashes.clone(), 0).unwrap_err()) == 'klyro: bad signature', 'own hash at index');
    assert(err(safe.execute_joint(transfer(10), 0, 1000, s.clone(), array![vectors::JOINT_STELLAR + 1, h.into()], 1).unwrap_err()) == 'klyro: bad signature', 'list is signed');
    assert(err(safe.execute_signed(transfer(10), 0, 1000, s.clone()).unwrap_err()) == 'klyro: bad signature', 'not a plain signature');
    assert(err(safe.execute_joint(transfer(11), 0, 1000, s.clone(), hashes.clone(), 1).unwrap_err()) == 'klyro: bad signature', 'other calls refused');
    acct.execute_joint(transfer(10), 0, 1000, s, hashes, 1);
    assert(token.balance_of(addr(0x999)) == 10, 'joint transfer ran');
    assert(acct.get_nonce() == 1, 'nonce bumped');
}
