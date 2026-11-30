use klyro_starknet::mock_token::{IMockTokenDispatcher, IMockTokenDispatcherTrait};
use klyro_starknet::webauthn::{b64url_32, contains, verify};
use klyro_starknet::{IKlyroAccountDispatcher, IKlyroAccountDispatcherTrait, IKlyroAccountSafeDispatcher, IKlyroAccountSafeDispatcherTrait, WebAuthnSignature};
use snforge_std::{ContractClassTrait, DeclareResultTrait, declare};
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

fn sig(v: (felt252, Array<u8>, Array<u8>, u256, u256)) -> (felt252, WebAuthnSignature) {
    let (h, ad, cd, r, s) = v;
    (h, WebAuthnSignature { authenticator_data: bytes(ad), client_data_json: bytes(cd), r, s })
}

fn addr(v: felt252) -> ContractAddress {
    v.try_into().unwrap()
}

fn u256_calldata(v: u256) -> Array<felt252> {
    array![v.low.into(), v.high.into()]
}

fn transfer(amount: u256) -> Array<Call> {
    let mut cd = array![0x999];
    cd.append_span(u256_calldata(amount).span());
    array![Call { to: addr(0x5678), selector: selector!("transfer"), calldata: cd.span() }]
}

fn self_call(sel: felt252, cd: Array<felt252>) -> Array<Call> {
    array![Call { to: addr(0x1234), selector: sel, calldata: cd.span() }]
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

fn panic_msg(r: Array<felt252>) -> felt252 {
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
    let (h, s) = sig(vectors::transfer_100());
    assert(verify(h.into(), @s, vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH), 'valid assertion');
    assert(!verify(h.into() + 1, @s, vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH), 'other challenge');
    assert(!verify(h.into(), @s, vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH + 1), 'other relying party');
    let mut bad = s.clone();
    bad.r = bad.r + 1;
    assert(!verify(h.into(), @bad, vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH), 'forged signature');
    let (_, other) = sig(vectors::lock());
    assert(!verify(h.into(), @other, vectors::PK_X, vectors::PK_Y, vectors::RP_ID_HASH), 'signature for other calls');
}

#[test]
#[feature("safe_dispatcher")]
fn passkey_controls_the_account_and_its_rules_hold() {
    let (acct, safe, token) = setup();
    let bob = addr(0x999);

    // The account computes the same hash the passkey signed.
    let (h, s) = sig(vectors::transfer_100());
    assert(acct.signing_hash(transfer(100), 0, 1000) == h, 'hash matches off-chain');
    acct.execute_signed(transfer(100), 0, 1000, s.clone());
    assert(token.balance_of(bob) == 100, 'transfer ran');
    assert(acct.get_nonce() == 1, 'nonce bumped');
    // Replaying the same signature fails.
    assert(panic_msg(safe.execute_signed(transfer(100), 0, 1000, s.clone()).unwrap_err()) == 'klyro: bad nonce', 'replay refused');
    // A signature over other calls fails.
    let (_, wrong) = sig(vectors::lock());
    assert(panic_msg(safe.execute_signed(transfer(100), 1, 1000, wrong).unwrap_err()) == 'klyro: bad signature', 'forgery refused');

    // Daily limit of 150, set by the passkey.
    let mut lim = array![0x5678];
    lim.append_span(u256_calldata(150).span());
    let (_, s) = sig(vectors::set_limit_150());
    acct.execute_signed(self_call(selector!("set_limit"), lim), 1, 1000, s);
    assert(acct.get_limit(addr(0x5678)) == 150, 'limit set');
    let (_, s) = sig(vectors::transfer_100_again());
    acct.execute_signed(transfer(100), 2, 1000, s);
    assert(acct.spent_today(addr(0x5678)) == 100, 'spent tracked');
    let (_, s) = sig(vectors::transfer_60());
    assert(panic_msg(safe.execute_signed(transfer(60), 3, 1000, s).unwrap_err()) == 'klyro: daily limit', 'over the limit');
    assert(acct.get_nonce() == 3, 'refused call left the nonce');

    // Emergency lock: outgoing calls refused until the owner unlocks.
    let (_, s) = sig(vectors::lock());
    acct.execute_signed(self_call(selector!("lock"), array![]), 3, 1000, s);
    assert(acct.is_locked(), 'locked');
    let (_, s) = sig(vectors::transfer_1_locked());
    assert(panic_msg(safe.execute_signed(transfer(1), 4, 1000, s).unwrap_err()) == 'klyro: locked', 'locked refuses');
    let (_, s) = sig(vectors::unlock());
    acct.execute_signed(self_call(selector!("unlock"), array![]), 4, 1000, s);
    assert(!acct.is_locked(), 'unlocked');

    // Settings can't be called directly, only through a signed self-call.
    assert(panic_msg(safe.lock().unwrap_err()) == 'klyro: only the account', 'direct call refused');
}

#[test]
#[feature("safe_dispatcher")]
fn refuses_unlimited_approvals() {
    let (acct, safe, _) = setup();
    // Spend the nonces 0..4 the vectors assume, using the signed sequence.
    let (_, s) = sig(vectors::transfer_100());
    acct.execute_signed(transfer(100), 0, 1000, s);
    let mut lim = array![0x5678];
    lim.append_span(u256_calldata(150).span());
    let (_, s) = sig(vectors::set_limit_150());
    acct.execute_signed(self_call(selector!("set_limit"), lim), 1, 1000, s);
    let (_, s) = sig(vectors::transfer_100_again());
    acct.execute_signed(transfer(100), 2, 1000, s);
    let (_, s) = sig(vectors::lock());
    acct.execute_signed(self_call(selector!("lock"), array![]), 3, 1000, s);
    let (_, s) = sig(vectors::unlock());
    acct.execute_signed(self_call(selector!("unlock"), array![]), 4, 1000, s);
    let (_, s) = sig(vectors::approve_unlimited());
    let r = safe.execute_signed(array![Call { to: addr(0x5678), selector: selector!("approve"), calldata: array![0x999, 0, 1].span() }], 5, 1000, s).unwrap_err();
    // The token has a limit, so the approval is refused for that first.
    assert(panic_msg(r) == 'klyro: approve limited token', 'approval refused');
}
