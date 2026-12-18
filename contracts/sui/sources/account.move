/// A Klyro account on Sui: a shared object that holds the coins, so the chain itself enforces the limits, allowlist,
/// lock, sessions and guardian recovery of the Stellar contract. Owners are Sui addresses, which a passkey can be.
///
/// Every account uses this one module, so whoever could upgrade the package could take what is in them all: the
/// publisher must make it immutable (`sui::package::make_immutable`) before anyone's money goes in. NOT AUDITED.
module klyro::account;

use std::type_name::{Self, TypeName};
use sui::balance::Balance;
use sui::clock::Clock;
use sui::coin::{Self, Coin};
use sui::derived_object;
use sui::dynamic_field as df;
use sui::event;
use sui::transfer::Receiving;
use sui::vec_map::{Self, VecMap};

const ENotOwner: u64 = 0;
const ELocked: u64 = 1;
const ENotAllowed: u64 = 2;
const EOverPerTx: u64 = 3;
const EOverDaily: u64 = 4;
const EInvalidLimit: u64 = 5;
const ENotGuardian: u64 = 6;
const EInvalidRecovery: u64 = 7;
const ERecoveryPending: u64 = 8;
const EAlreadyApproved: u64 = 9;
const ENoRecovery: u64 = 10;
const ETimelock: u64 = 11;
const EInvalidSession: u64 = 12;
const ESession: u64 = 13;
const EFull: u64 = 14;
const ELastOwner: u64 = 15;
const EInvalidAmount: u64 = 16;
const ENotEnough: u64 = 17;

const DAY_MS: u64 = 86_400_000;
const MAX_SESSION_MS: u64 = 30 * 86_400_000;
const MIN_TIMELOCK_MS: u64 = 600_000;
const MAX_TIMELOCK_MS: u64 = 30 * 86_400_000;
const MAX_GUARDIANS: u64 = 7;
const MAX_ALLOWLIST: u64 = 50;
const MAX_OWNERS: u64 = 10;
const MAX_SESSIONS: u64 = 20;
const MAX_LIMITS: u64 = 50;

/// Accounts are derived from it, so an owner's account address is known before it exists, and there is only one.
public struct Registry has key { id: UID }

public struct Account has key {
    id: UID,
    owners: vector<address>,
    locked: bool,
    allowlist_on: bool,
    allowlist: vector<address>,
    limits: VecMap<TypeName, Limit>,
    sessions: VecMap<address, Session>,
    guardians: vector<address>,
    threshold: u64,
    timelock_ms: u64,
    recovery: Option<Recovery>,
}
/// Where the account keeps its `T`.
public struct Vault<phantom T> has copy, drop, store {}
public struct Limit has copy, drop, store { per_tx: u64, daily: u64, day: u64, spent: u64 }
public struct Session has copy, drop, store { token: TypeName, limit: u64, spent: u64, expires_at: u64, recipient: Option<address> }
public struct Recovery has copy, drop, store { new_owner: address, approvals: vector<address>, executable_at: u64 }

/// Every change of settings, for the security timeline.
public struct Changed has copy, drop { account: ID, what: vector<u8>, by: address }
public struct Sent has copy, drop { account: ID, token: TypeName, amount: u64, to: address, by: address }

fun init(ctx: &mut TxContext) {
    transfer::share_object(Registry { id: object::new(ctx) })
}

/// Anyone may open an account for an owner and pay for it: it starts with no guardians, so that gains them nothing.
public fun create(registry: &mut Registry, owner: address) {
    transfer::share_object(Account {
        id: derived_object::claim(&mut registry.id, owner),
        owners: vector[owner],
        locked: false,
        allowlist_on: false,
        allowlist: vector[],
        limits: vec_map::empty(),
        sessions: vec_map::empty(),
        guardians: vector[],
        threshold: 0,
        timelock_ms: 0,
        recovery: option::none(),
    })
}

/* ------------------------------------------------------------ money */

public fun deposit<T>(self: &mut Account, coin: Coin<T>) {
    let v = Vault<T> {};
    if (df::exists(&self.id, v)) {
        df::borrow_mut<Vault<T>, Balance<T>>(&mut self.id, v).join(coin.into_balance());
    } else {
        df::add(&mut self.id, v, coin.into_balance());
    }
}

/// Brings in a coin that was sent to the account's address. Anyone may call it: it only adds to the account.
public fun receive<T>(self: &mut Account, coin: Receiving<Coin<T>>) {
    let coin = transfer::public_receive(&mut self.id, coin);
    self.deposit(coin)
}

/// The only way out. The sender is an owner, or a session key within its own limit. Several sends in one transaction
/// are each held to every rule.
public fun send<T>(self: &mut Account, amount: u64, to: address, clock: &Clock, ctx: &mut TxContext) {
    let by = ctx.sender();
    let token = type_name::with_original_ids<T>();
    let now = clock.timestamp_ms();
    assert!(!self.locked, ELocked);
    assert!(amount > 0, EInvalidAmount);
    if (!self.owners.contains(&by)) {
        assert!(self.sessions.contains(&by), ENotOwner);
        let s = &mut self.sessions[&by];
        assert!(now < s.expires_at && s.token == token && amount <= s.limit - s.spent, ESession);
        assert!(s.recipient.is_none() || s.recipient.contains(&to), ESession);
        s.spent = s.spent + amount;
    };
    assert!(!self.allowlist_on || self.allowlist.contains(&to), ENotAllowed);
    if (self.limits.contains(&token)) {
        let l = &mut self.limits[&token];
        let day = now / DAY_MS;
        if (l.day != day) {
            l.day = day;
            l.spent = 0;
        };
        assert!(amount <= l.per_tx, EOverPerTx);
        // Lowering the limit can leave more spent than it allows.
        assert!(l.spent <= l.daily && amount <= l.daily - l.spent, EOverDaily);
        l.spent = l.spent + amount;
    };
    assert!(self.balance<T>() >= amount, ENotEnough);
    let out = coin::take(df::borrow_mut<Vault<T>, Balance<T>>(&mut self.id, Vault<T> {}), amount, ctx);
    event::emit(Sent { account: object::id(self), token, amount, to, by });
    transfer::public_transfer(out, to)
}

/* ------------------------------------------------------------ settings, by an owner */

public fun set_limit<T>(self: &mut Account, per_tx: u64, daily: u64, ctx: &TxContext) {
    self.owned(b"limit_set", ctx);
    assert!(per_tx > 0 && per_tx <= daily, EInvalidLimit);
    let token = type_name::with_original_ids<T>();
    if (self.limits.contains(&token)) {
        // What was already sent today still counts.
        let l = &mut self.limits[&token];
        l.per_tx = per_tx;
        l.daily = daily;
    } else {
        assert!(self.limits.length() < MAX_LIMITS, EFull);
        self.limits.insert(token, Limit { per_tx, daily, day: 0, spent: 0 });
    }
}
public fun remove_limit<T>(self: &mut Account, ctx: &TxContext) {
    self.owned(b"limit_removed", ctx);
    self.limits.remove(&type_name::with_original_ids<T>());
}

public fun set_allowlist(self: &mut Account, on: bool, ctx: &TxContext) {
    self.owned(b"allowlist_set", ctx);
    self.allowlist_on = on;
}
public fun allow(self: &mut Account, who: address, ctx: &TxContext) {
    self.owned(b"allowed", ctx);
    if (self.allowlist.contains(&who)) return;
    assert!(self.allowlist.length() < MAX_ALLOWLIST, EFull);
    self.allowlist.push_back(who);
}
public fun disallow(self: &mut Account, who: address, ctx: &TxContext) {
    self.owned(b"disallowed", ctx);
    drop_from(&mut self.allowlist, who);
}

public fun lock(self: &mut Account, ctx: &TxContext) {
    self.owned(b"locked", ctx);
    self.locked = true;
}
/// For when the owner cannot act. Only an owner unlocks.
public fun guardian_lock(self: &mut Account, ctx: &TxContext) {
    assert!(self.guardians.contains(&ctx.sender()), ENotGuardian);
    self.changed(b"locked", ctx.sender());
    self.locked = true;
}
public fun unlock(self: &mut Account, ctx: &TxContext) {
    self.owned(b"unlocked", ctx);
    self.locked = false;
}

/// Another device's passkey. It can do everything this one can.
public fun add_owner(self: &mut Account, who: address, ctx: &TxContext) {
    self.owned(b"owner_added", ctx);
    if (self.owners.contains(&who)) return;
    assert!(self.owners.length() < MAX_OWNERS, EFull);
    self.owners.push_back(who);
}
public fun remove_owner(self: &mut Account, who: address, ctx: &TxContext) {
    self.owned(b"owner_removed", ctx);
    drop_from(&mut self.owners, who);
    assert!(!self.owners.is_empty(), ELastOwner);
}

/// A key that can send up to `limit` of `T` until `expires_at`, to one recipient when given. It cannot change anything.
public fun create_session<T>(self: &mut Account, key: address, limit: u64, expires_at: u64, recipient: Option<address>, clock: &Clock, ctx: &TxContext) {
    self.owned(b"session_created", ctx);
    let now = clock.timestamp_ms();
    assert!(limit > 0 && expires_at > now && expires_at <= now + MAX_SESSION_MS && !self.owners.contains(&key), EInvalidSession);
    if (self.sessions.contains(&key)) { self.sessions.remove(&key); };
    assert!(self.sessions.length() < MAX_SESSIONS, EFull);
    self.sessions.insert(key, Session { token: type_name::with_original_ids<T>(), limit, spent: 0, expires_at, recipient });
}
public fun revoke_session(self: &mut Account, key: address, ctx: &TxContext) {
    self.owned(b"session_revoked", ctx);
    if (self.sessions.contains(&key)) { self.sessions.remove(&key); };
}

/* ------------------------------------------------------------ recovery */

/// No guardians and a threshold of 0 turns recovery off. Also cancels one in progress.
public fun set_recovery(self: &mut Account, guardians: vector<address>, threshold: u64, timelock_ms: u64, ctx: &TxContext) {
    self.owned(b"recovery_set", ctx);
    let n = guardians.length();
    assert!(n <= MAX_GUARDIANS && timelock_ms >= MIN_TIMELOCK_MS && timelock_ms <= MAX_TIMELOCK_MS, EInvalidRecovery);
    assert!(if (n == 0) threshold == 0 else threshold > 0 && threshold <= n, EInvalidRecovery);
    n.do!(|i| {
        let (_, first) = guardians.index_of(&guardians[i]);
        assert!(first == i && !self.owners.contains(&guardians[i]), EInvalidRecovery);
    });
    self.guardians = guardians;
    self.threshold = threshold;
    self.timelock_ms = timelock_ms;
    self.recovery = option::none();
}
public fun cancel_recovery(self: &mut Account, ctx: &TxContext) {
    self.owned(b"recovery_cancelled", ctx);
    self.recovery = option::none();
}

public fun approve_recovery(self: &mut Account, new_owner: address, clock: &Clock, ctx: &TxContext) {
    let by = ctx.sender();
    assert!(self.guardians.contains(&by), ENotGuardian);
    // Once the wait has started, one guardian cannot restart it with another key. The owner can still cancel it.
    if (self.recovery.is_some_and!(|r| r.new_owner != new_owner)) {
        assert!(self.recovery.borrow().executable_at == 0, ERecoveryPending);
        self.recovery = option::none();
    };
    if (self.recovery.is_none()) self.recovery = option::some(Recovery { new_owner, approvals: vector[], executable_at: 0 });
    let r = self.recovery.borrow_mut();
    assert!(!r.approvals.contains(&by), EAlreadyApproved);
    r.approvals.push_back(by);
    if (r.executable_at == 0 && r.approvals.length() >= self.threshold) r.executable_at = clock.timestamp_ms() + self.timelock_ms;
    self.changed(b"recovery_approved", by)
}

/// After the threshold and the wait: the new owner replaces every owner, and every session ends. Anyone may call it.
public fun execute_recovery(self: &mut Account, clock: &Clock, ctx: &TxContext) {
    assert!(self.recovery.is_some() && self.recovery.borrow().executable_at != 0, ENoRecovery);
    assert!(clock.timestamp_ms() >= self.recovery.borrow().executable_at, ETimelock);
    self.owners = vector[self.recovery.extract().new_owner];
    self.sessions = vec_map::empty();
    self.changed(b"recovered", ctx.sender())
}

/* ------------------------------------------------------------ reading */

public fun balance<T>(self: &Account): u64 {
    let v = Vault<T> {};
    if (df::exists(&self.id, v)) df::borrow<Vault<T>, Balance<T>>(&self.id, v).value() else 0
}
public fun address_for(registry: &Registry, owner: address): address {
    derived_object::derive_address(registry.id.to_inner(), owner)
}
public fun owners(self: &Account): vector<address> { self.owners }
public fun is_locked(self: &Account): bool { self.locked }
public fun recovery_at(self: &Account): u64 { if (self.recovery.is_some()) self.recovery.borrow().executable_at else 0 }

/* ------------------------------------------------------------ inside */

fun owned(self: &Account, what: vector<u8>, ctx: &TxContext) {
    assert!(self.owners.contains(&ctx.sender()), ENotOwner);
    self.changed(what, ctx.sender())
}
fun changed(self: &Account, what: vector<u8>, by: address) {
    event::emit(Changed { account: object::id(self), what, by })
}
fun drop_from(list: &mut vector<address>, who: address) {
    let (found, i) = list.index_of(&who);
    if (found) { list.remove(i); }
}

#[test_only]
public fun init_for_testing(ctx: &mut TxContext) { init(ctx) }
