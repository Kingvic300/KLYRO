/// Every rule of the account, and each way round it that the Stellar tests try.
#[test_only]
module klyro::account_tests;

use klyro::account::{Self, Account, Registry};
use sui::clock::{Self, Clock};
use sui::coin::{Self, Coin};
use sui::sui::SUI;
use sui::test_scenario::{Self as ts, Scenario};

public struct OTHER has drop {}

const OWNER: address = @0xA;
const FRIEND: address = @0xB;
const THIEF: address = @0xC;
const G1: address = @0xD1;
const G2: address = @0xD2;
const G3: address = @0xD3;
const NEW: address = @0xE;
const APP: address = @0xF;
const HOUR: u64 = 3_600_000;
const DAY: u64 = 86_400_000;

fun start(): (Scenario, Clock) {
    let mut s = ts::begin(THIEF);
    account::init_for_testing(s.ctx());
    s.next_tx(THIEF);
    let mut reg = s.take_shared<Registry>();
    let expected = reg.address_for(OWNER);
    reg.create(OWNER);
    ts::return_shared(reg);
    let mut clock = clock::create_for_testing(s.ctx());
    clock.set_for_testing(100 * DAY);
    s.next_tx(OWNER);
    let mut a = s.take_shared<Account>();
    assert!(object::id_address(&a) == expected);
    assert!(a.owners() == vector[OWNER]);
    a.deposit(coin::mint_for_testing<SUI>(1000, s.ctx()));
    ts::return_shared(a);
    (s, clock)
}
macro fun as_($s: &mut Scenario, $who: address, $f: |&mut Account, &mut TxContext|) {
    let s = $s;
    s.next_tx($who);
    let mut a = s.take_shared<Account>();
    $f(&mut a, s.ctx());
    ts::return_shared(a);
}
fun got(s: &mut Scenario, who: address): u64 {
    s.next_tx(who);
    let mut n = 0;
    s.ids_for_sender<Coin<SUI>>().do!(|id| {
        let c = s.take_from_sender_by_id<Coin<SUI>>(id);
        n = n + c.value();
        s.return_to_sender(c);
    });
    n
}
fun end(s: Scenario, clock: Clock) {
    clock.destroy_for_testing();
    s.end();
}
fun guarded(s: &mut Scenario) {
    as_!(s, OWNER, |a, ctx| a.set_recovery(vector[G1, G2, G3], 2, HOUR, ctx));
}

#[test]
fun owner_sends_and_sent_coins_come_in() {
    let (mut s, clock) = start();
    as_!(&mut s, OWNER, |a, ctx| a.send<SUI>(300, FRIEND, &clock, ctx));
    assert!(got(&mut s, FRIEND) == 300);
    s.next_tx(FRIEND);
    let a = s.take_shared<Account>();
    let at = object::id_address(&a);
    ts::return_shared(a);
    transfer::public_transfer(coin::mint_for_testing<SUI>(50, s.ctx()), at);
    s.next_tx(THIEF);
    let mut a = s.take_shared<Account>();
    let t = ts::most_recent_receiving_ticket<Coin<SUI>>(&object::id(&a));
    a.receive(t);
    assert!(a.balance<SUI>() == 750 && a.balance<OTHER>() == 0);
    ts::return_shared(a);
    end(s, clock)
}

#[test, expected_failure]
fun one_account_for_each_owner() {
    let (mut s, _clock) = start();
    s.next_tx(THIEF);
    let mut reg = s.take_shared<Registry>();
    reg.create(OWNER);
    abort 0
}
#[test, expected_failure(abort_code = account::ENotOwner)]
fun a_stranger_cannot_send() {
    let (mut s, clock) = start();
    as_!(&mut s, THIEF, |a, ctx| a.send<SUI>(1, THIEF, &clock, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::ENotOwner)]
fun a_stranger_cannot_change_settings() {
    let (mut s, _clock) = start();
    as_!(&mut s, THIEF, |a, ctx| a.add_owner(THIEF, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::ENotEnough)]
fun cannot_send_more_than_it_holds() {
    let (mut s, clock) = start();
    as_!(&mut s, OWNER, |a, ctx| a.send<SUI>(1001, FRIEND, &clock, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::EInvalidAmount)]
fun cannot_send_nothing() {
    let (mut s, clock) = start();
    as_!(&mut s, OWNER, |a, ctx| a.send<SUI>(0, FRIEND, &clock, ctx));
    abort 99
}

#[test]
fun the_daily_limit_starts_again_the_next_day() {
    let (mut s, mut clock) = start();
    as_!(&mut s, OWNER, |a, ctx| {
        a.set_limit<SUI>(100, 150, ctx);
        a.send<SUI>(100, FRIEND, &clock, ctx);
        a.send<SUI>(50, FRIEND, &clock, ctx);
    });
    clock.increment_for_testing(DAY);
    as_!(&mut s, OWNER, |a, ctx| a.send<SUI>(100, FRIEND, &clock, ctx));
    assert!(got(&mut s, FRIEND) == 250);
    end(s, clock)
}
#[test, expected_failure(abort_code = account::EOverPerTx)]
fun over_the_limit_for_one() {
    let (mut s, clock) = start();
    as_!(&mut s, OWNER, |a, ctx| { a.set_limit<SUI>(100, 150, ctx); a.send<SUI>(101, FRIEND, &clock, ctx) });
    abort 99
}
#[test, expected_failure(abort_code = account::EOverDaily)]
fun splitting_a_payment_does_not_beat_the_daily_limit() {
    let (mut s, clock) = start();
    as_!(&mut s, OWNER, |a, ctx| { a.set_limit<SUI>(100, 150, ctx); a.send<SUI>(100, FRIEND, &clock, ctx); a.send<SUI>(51, FRIEND, &clock, ctx) });
    abort 99
}
#[test, expected_failure(abort_code = account::EOverDaily)]
fun setting_the_limit_again_does_not_forget_today() {
    let (mut s, clock) = start();
    as_!(&mut s, OWNER, |a, ctx| { a.set_limit<SUI>(100, 150, ctx); a.send<SUI>(100, FRIEND, &clock, ctx); a.set_limit<SUI>(60, 60, ctx); a.send<SUI>(1, FRIEND, &clock, ctx) });
    abort 99
}

#[test]
fun the_allowlist_lets_its_own_through() {
    let (mut s, clock) = start();
    as_!(&mut s, OWNER, |a, ctx| { a.allow(FRIEND, ctx); a.set_allowlist(true, ctx); a.send<SUI>(5, FRIEND, &clock, ctx) });
    assert!(got(&mut s, FRIEND) == 5);
    end(s, clock)
}
#[test, expected_failure(abort_code = account::ENotAllowed)]
fun the_allowlist_stops_others() {
    let (mut s, clock) = start();
    as_!(&mut s, OWNER, |a, ctx| { a.allow(FRIEND, ctx); a.set_allowlist(true, ctx); a.disallow(FRIEND, ctx); a.send<SUI>(5, FRIEND, &clock, ctx) });
    abort 99
}

#[test, expected_failure(abort_code = account::ELocked)]
fun a_guardian_can_lock() {
    let (mut s, clock) = start();
    guarded(&mut s);
    as_!(&mut s, G1, |a, ctx| a.guardian_lock(ctx));
    as_!(&mut s, OWNER, |a, ctx| a.send<SUI>(5, FRIEND, &clock, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::ENotOwner)]
fun a_guardian_cannot_unlock() {
    let (mut s, _clock) = start();
    guarded(&mut s);
    as_!(&mut s, G1, |a, ctx| { a.guardian_lock(ctx); a.unlock(ctx) });
    abort 99
}
#[test, expected_failure(abort_code = account::ENotGuardian)]
fun a_stranger_cannot_lock() {
    let (mut s, _clock) = start();
    as_!(&mut s, THIEF, |a, ctx| a.guardian_lock(ctx));
    abort 99
}

#[test]
fun a_session_pays_its_recipient_within_its_limit() {
    let (mut s, clock) = start();
    let until = clock.timestamp_ms() + HOUR;
    as_!(&mut s, OWNER, |a, ctx| a.create_session<SUI>(APP, 20, until, option::some(FRIEND), &clock, ctx));
    as_!(&mut s, APP, |a, ctx| { a.send<SUI>(15, FRIEND, &clock, ctx); a.send<SUI>(5, FRIEND, &clock, ctx) });
    assert!(got(&mut s, FRIEND) == 20);
    end(s, clock)
}
fun bad_session(amount: u64, to: address, later: u64) {
    let (mut s, mut clock) = start();
    let until = clock.timestamp_ms() + HOUR;
    as_!(&mut s, OWNER, |a, ctx| a.create_session<SUI>(APP, 20, until, option::some(FRIEND), &clock, ctx));
    clock.increment_for_testing(later);
    as_!(&mut s, APP, |a, ctx| { a.send<SUI>(1, FRIEND, &clock, ctx); a.send<SUI>(amount, to, &clock, ctx) });
    abort 99
}
#[test, expected_failure(abort_code = account::ESession)]
fun a_session_cannot_pass_its_limit() { bad_session(20, FRIEND, 0) }
#[test, expected_failure(abort_code = account::ESession)]
fun a_session_cannot_pay_others() { bad_session(1, THIEF, 0) }
#[test, expected_failure(abort_code = account::ESession)]
fun a_session_ends() { bad_session(1, FRIEND, HOUR) }
#[test, expected_failure(abort_code = account::ESession)]
fun a_session_is_for_one_token() {
    let (mut s, clock) = start();
    let until = clock.timestamp_ms() + HOUR;
    as_!(&mut s, OWNER, |a, ctx| { a.deposit(coin::mint_for_testing<OTHER>(9, ctx)); a.create_session<SUI>(APP, 20, until, option::none(), &clock, ctx) });
    as_!(&mut s, APP, |a, ctx| a.send<OTHER>(1, APP, &clock, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::ENotOwner)]
fun a_session_cannot_manage_the_account() {
    let (mut s, clock) = start();
    let until = clock.timestamp_ms() + HOUR;
    as_!(&mut s, OWNER, |a, ctx| a.create_session<SUI>(APP, 20, until, option::none(), &clock, ctx));
    as_!(&mut s, APP, |a, ctx| a.set_limit<SUI>(1000, 1000, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::ENotOwner)]
fun a_revoked_session_is_gone() {
    let (mut s, clock) = start();
    let until = clock.timestamp_ms() + HOUR;
    as_!(&mut s, OWNER, |a, ctx| { a.create_session<SUI>(APP, 20, until, option::none(), &clock, ctx); a.revoke_session(APP, ctx) });
    as_!(&mut s, APP, |a, ctx| a.send<SUI>(1, APP, &clock, ctx));
    abort 99
}

#[test]
fun guardians_recover_after_the_wait() {
    let (mut s, mut clock) = start();
    guarded(&mut s);
    let until = clock.timestamp_ms() + DAY;
    as_!(&mut s, OWNER, |a, ctx| { a.add_owner(THIEF, ctx); a.create_session<SUI>(APP, 20, until, option::none(), &clock, ctx) });
    as_!(&mut s, G1, |a, ctx| a.approve_recovery(THIEF, &clock, ctx));
    as_!(&mut s, G2, |a, ctx| a.approve_recovery(NEW, &clock, ctx));
    as_!(&mut s, G1, |a, ctx| { assert!(a.recovery_at() == 0); a.approve_recovery(NEW, &clock, ctx) });
    clock.increment_for_testing(HOUR);
    as_!(&mut s, FRIEND, |a, ctx| { a.execute_recovery(&clock, ctx); assert!(a.owners() == vector[NEW]) });
    as_!(&mut s, NEW, |a, ctx| a.send<SUI>(1000, NEW, &clock, ctx));
    assert!(got(&mut s, NEW) == 1000);
    end(s, clock)
}
#[test, expected_failure(abort_code = account::ENotOwner)]
fun the_old_owner_is_out() {
    let (mut s, mut clock) = start();
    guarded(&mut s);
    as_!(&mut s, G1, |a, ctx| a.approve_recovery(NEW, &clock, ctx));
    as_!(&mut s, G2, |a, ctx| a.approve_recovery(NEW, &clock, ctx));
    clock.increment_for_testing(HOUR);
    as_!(&mut s, OWNER, |a, ctx| { a.execute_recovery(&clock, ctx); a.send<SUI>(1, OWNER, &clock, ctx) });
    abort 99
}
#[test, expected_failure(abort_code = account::ETimelock)]
fun not_before_the_wait_is_over() {
    let (mut s, mut clock) = start();
    guarded(&mut s);
    as_!(&mut s, G1, |a, ctx| a.approve_recovery(NEW, &clock, ctx));
    as_!(&mut s, G2, |a, ctx| a.approve_recovery(NEW, &clock, ctx));
    // Set, not added: the test clock also moves by itself with each transaction.
    let mut at = 0;
    as_!(&mut s, G1, |a, _ctx| at = a.recovery_at());
    clock.set_for_testing(at - 1);
    as_!(&mut s, G1, |a, ctx| a.execute_recovery(&clock, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::ENoRecovery)]
fun one_guardian_is_not_enough() {
    let (mut s, mut clock) = start();
    guarded(&mut s);
    as_!(&mut s, G1, |a, ctx| a.approve_recovery(NEW, &clock, ctx));
    clock.increment_for_testing(DAY);
    as_!(&mut s, G1, |a, ctx| a.execute_recovery(&clock, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::EAlreadyApproved)]
fun a_guardian_counts_once() {
    let (mut s, clock) = start();
    guarded(&mut s);
    as_!(&mut s, G1, |a, ctx| { a.approve_recovery(NEW, &clock, ctx); a.approve_recovery(NEW, &clock, ctx) });
    abort 99
}
#[test, expected_failure(abort_code = account::ERecoveryPending)]
fun a_guardian_cannot_swap_the_key_once_the_wait_started() {
    let (mut s, clock) = start();
    guarded(&mut s);
    as_!(&mut s, G1, |a, ctx| a.approve_recovery(NEW, &clock, ctx));
    as_!(&mut s, G2, |a, ctx| a.approve_recovery(NEW, &clock, ctx));
    as_!(&mut s, G3, |a, ctx| a.approve_recovery(THIEF, &clock, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::ENoRecovery)]
fun the_owner_can_cancel() {
    let (mut s, mut clock) = start();
    guarded(&mut s);
    as_!(&mut s, G1, |a, ctx| a.approve_recovery(NEW, &clock, ctx));
    as_!(&mut s, G2, |a, ctx| a.approve_recovery(NEW, &clock, ctx));
    as_!(&mut s, OWNER, |a, ctx| a.cancel_recovery(ctx));
    clock.increment_for_testing(DAY);
    as_!(&mut s, G1, |a, ctx| a.execute_recovery(&clock, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::EInvalidRecovery)]
fun the_same_guardian_twice_is_refused() {
    let (mut s, _clock) = start();
    as_!(&mut s, OWNER, |a, ctx| a.set_recovery(vector[G1, G1], 2, HOUR, ctx));
    abort 99
}
#[test, expected_failure(abort_code = account::ELastOwner)]
fun the_last_owner_stays() {
    let (mut s, _clock) = start();
    as_!(&mut s, OWNER, |a, ctx| a.remove_owner(OWNER, ctx));
    abort 99
}
