// Package account holds GNOT for people, so the chain itself enforces the limits, allowlist, lock, sessions and
// guardian recovery of Klyro's Stellar contract. Only GNOT moved in with Deposit is protected: GNOT at a person's own
// g1 address is not. Nobody, Klyro included, can change this code or move anyone's GNOT. NOT AUDITED.
package account

import (
	"chain"
	"chain/banker"
	"chain/runtime"
	"chain/runtime/unsafe"
	"strconv"
	"time"

	"gno.land/p/nt/avl/v0"
)

const (
	denom        = "ugnot"
	day          = int64(86400)
	maxSession   = 30 * day
	minTimelock  = int64(600)
	maxTimelock  = 30 * day
	maxGuardians = 7
	maxAllowlist = 50
	maxOwners    = 10
	maxSessions  = 20
)

type session struct {
	limit, spent, expiresAt int64
	recipient               address // "" for anyone
}

type recovery struct {
	newOwner     address
	approvals    []address
	executableAt int64 // 0 until enough guardians approved
}

type account struct {
	balance      int64
	owners       []address
	locked       bool
	allowlistOn  bool
	allowlist    []address
	perTx, daily int64 // 0 for no limit
	day, spent   int64
	sessions     *avl.Tree // address -> *session
	guardians    []address
	threshold    int
	timelock     int64
	recovery     *recovery
}

var accounts = avl.NewTree() // the address that opened it -> *account

// Create opens the caller's account. Its id is their address, and stays so after a recovery.
func Create(cur realm) {
	who := user(cur)
	if accounts.Has(string(who)) {
		panic("you already have an account")
	}
	accounts.Set(string(who), &account{owners: []address{who}, sessions: avl.NewTree()})
	changed(string(who), "created", who)
}

// Deposit adds the GNOT sent with the call to an account. Anyone may.
func Deposit(cur realm, id string) {
	a := get(id)
	// Only a direct call: what a person sends with one really landed here, once.
	runtime.AssertOriginCall()
	if !cur.Previous().IsUserCall() {
		panic("a direct call only")
	}
	sent := unsafe.OriginSend()
	if len(sent) != 1 || sent[0].Denom != denom || sent[0].Amount <= 0 {
		panic("send GNOT with this call")
	}
	a.balance += sent[0].Amount
	chain.Emit("Deposit", "account", id, "amount", itoa(sent[0].Amount), "from", string(cur.Previous().Address()))
}

// Send is the only way out. The caller is an owner, or a session key within its own limit.
func Send(cur realm, id string, to address, amount int64) {
	a, by := get(id), user(cur)
	if a.locked {
		panic("this account is locked")
	}
	if amount <= 0 {
		panic("invalid amount")
	}
	if !to.IsValid() || to == cur.Address() {
		panic("invalid recipient")
	}
	now := time.Now().Unix()
	var s *session
	if !has(a.owners, by) {
		v := a.sessions.Get(string(by))
		if v == nil {
			panic("not an owner")
		}
		s = v.(*session)
		if now >= s.expiresAt || amount > s.limit-s.spent || (s.recipient != "" && s.recipient != to) {
			panic("outside what this session may do")
		}
	}
	if a.allowlistOn && !has(a.allowlist, to) {
		panic("that address is not on the allowlist")
	}
	if a.day != now/day {
		a.day, a.spent = now/day, 0
	}
	if a.perTx > 0 {
		if amount > a.perTx {
			panic("over the limit for one payment")
		}
		// Lowering the limit can leave more spent than it allows.
		if amount > a.daily-a.spent {
			panic("over the daily limit")
		}
	}
	if amount > a.balance {
		panic("not enough GNOT")
	}
	if s != nil {
		s.spent += amount
	}
	a.spent += amount
	a.balance -= amount
	banker.NewBanker(banker.BankerTypeRealmSend, cur).SendCoins(cur.Address(), to, chain.Coins{{denom, amount}})
	chain.Emit("Sent", "account", id, "amount", itoa(amount), "to", string(to), "by", string(by))
}

// ------------------------------------------------------------ settings, by an owner

// SetLimit caps one payment and one UTC day, in ugnot. What was already sent today counts.
func SetLimit(cur realm, id string, perTx, daily int64) {
	a := owned(cur, id, "limit_set")
	if perTx <= 0 || perTx > daily {
		panic("invalid limit")
	}
	a.perTx, a.daily = perTx, daily
}

func RemoveLimit(cur realm, id string) {
	a := owned(cur, id, "limit_removed")
	a.perTx, a.daily = 0, 0
}

func SetAllowlist(cur realm, id string, on bool) {
	owned(cur, id, "allowlist_set").allowlistOn = on
}

func Allow(cur realm, id string, who address) {
	a := owned(cur, id, "allowed")
	a.allowlist = add(a.allowlist, who, maxAllowlist)
}

func Disallow(cur realm, id string, who address) {
	a := owned(cur, id, "disallowed")
	a.allowlist = without(a.allowlist, who)
}

func Lock(cur realm, id string) { owned(cur, id, "locked").locked = true }

// GuardianLock is for when the owner cannot act. Only an owner unlocks.
func GuardianLock(cur realm, id string) {
	a, by := get(id), user(cur)
	if !has(a.guardians, by) {
		panic("not a guardian")
	}
	a.locked = true
	changed(id, "locked", by)
}

func Unlock(cur realm, id string) { owned(cur, id, "unlocked").locked = false }

// AddOwner adds another device's address. It can do everything this one can.
func AddOwner(cur realm, id string, who address) {
	a := owned(cur, id, "owner_added")
	a.owners = add(a.owners, who, maxOwners)
}

func RemoveOwner(cur realm, id string, who address) {
	a := owned(cur, id, "owner_removed")
	left := without(a.owners, who)
	if len(left) == 0 {
		panic("the last owner stays")
	}
	a.owners = left
}

// CreateSession lets key send up to limit until expiresAt, to one recipient unless that is "". It cannot change anything.
func CreateSession(cur realm, id string, key address, limit, expiresAt int64, recipient address) {
	a := owned(cur, id, "session_created")
	now := time.Now().Unix()
	if !key.IsValid() || has(a.owners, key) || limit <= 0 || expiresAt <= now || expiresAt > now+maxSession || (recipient != "" && !recipient.IsValid()) {
		panic("invalid session")
	}
	if !a.sessions.Has(string(key)) && a.sessions.Size() >= maxSessions {
		panic("too many sessions")
	}
	a.sessions.Set(string(key), &session{limit: limit, expiresAt: expiresAt, recipient: recipient})
}

func RevokeSession(cur realm, id string, key address) {
	owned(cur, id, "session_revoked").sessions.Remove(string(key))
}

// ------------------------------------------------------------ recovery

// SetRecovery takes guardians as "g1…,g1…" and the wait in seconds. No guardians and 0 turns recovery off. It also
// cancels one in progress.
func SetRecovery(cur realm, id, guardians string, threshold int, timelock int64) {
	a := owned(cur, id, "recovery_set")
	list := split(guardians)
	if len(list) > maxGuardians || timelock < minTimelock || timelock > maxTimelock || threshold < 0 || threshold > len(list) || (len(list) > 0 && threshold == 0) {
		panic("invalid recovery")
	}
	for i, g := range list {
		if !g.IsValid() || has(list[:i], g) || has(a.owners, g) {
			panic("invalid recovery")
		}
	}
	a.guardians, a.threshold, a.timelock, a.recovery = list, threshold, timelock, nil
}

func CancelRecovery(cur realm, id string) { owned(cur, id, "recovery_cancelled").recovery = nil }

func ApproveRecovery(cur realm, id string, newOwner address) {
	a, by := get(id), user(cur)
	if !has(a.guardians, by) {
		panic("not a guardian")
	}
	if !newOwner.IsValid() {
		panic("invalid owner")
	}
	if a.recovery != nil && a.recovery.newOwner != newOwner {
		// Once the wait has started, one guardian cannot restart it with another key. The owner can still cancel it.
		if a.recovery.executableAt != 0 {
			panic("a recovery is already waiting")
		}
		a.recovery = nil
	}
	if a.recovery == nil {
		a.recovery = &recovery{newOwner: newOwner}
	}
	r := a.recovery
	if has(r.approvals, by) {
		panic("you already approved")
	}
	r.approvals = append(r.approvals, by)
	if r.executableAt == 0 && len(r.approvals) >= a.threshold {
		r.executableAt = time.Now().Unix() + a.timelock
	}
	changed(id, "recovery_approved", by)
}

// ExecuteRecovery, after the approvals and the wait, makes the new owner the only one and ends every session. Anyone may.
func ExecuteRecovery(cur realm, id string) {
	a, by := get(id), user(cur)
	if a.recovery == nil || a.recovery.executableAt == 0 {
		panic("no recovery is ready")
	}
	if time.Now().Unix() < a.recovery.executableAt {
		panic("the wait is not over")
	}
	a.owners, a.sessions, a.recovery = []address{a.recovery.newOwner}, avl.NewTree(), nil
	changed(id, "recovered", by)
}

// ------------------------------------------------------------ reading

func Balance(id string) int64 { return get(id).balance }

func Locked(id string) bool { return get(id).locked }

func IsOwner(id string, who address) bool { return has(get(id).owners, who) }

// RecoveryAt is when a waiting recovery can run, 0 when none is waiting.
func RecoveryAt(id string) int64 {
	if r := get(id).recovery; r != nil {
		return r.executableAt
	}
	return 0
}

func Render(path string) string {
	if path == "" {
		return "# Klyro accounts\n\n" + strconv.Itoa(accounts.Size()) + " accounts. Not audited.\n"
	}
	v := accounts.Get(path)
	if v == nil {
		return "No such account.\n"
	}
	a := v.(*account)
	return "# " + path + "\n\n" + itoa(a.balance) + " ugnot\n\nLocked: " + strconv.FormatBool(a.locked) + "\n"
}

// ------------------------------------------------------------ inside

// user is the person calling. A contract in between is refused: it could use a person's call for something else.
func user(cur realm) address {
	if !cur.Previous().IsUserCall() {
		panic("a direct call only")
	}
	return cur.Previous().Address()
}

func get(id string) *account {
	v := accounts.Get(id)
	if v == nil {
		panic("no such account")
	}
	return v.(*account)
}

func owned(cur realm, id, what string) *account {
	a, by := get(id), user(cur)
	if !has(a.owners, by) {
		panic("not an owner")
	}
	changed(id, what, by)
	return a
}

func changed(id, what string, by address) {
	chain.Emit("Changed", "account", id, "what", what, "by", string(by))
}

func has(list []address, who address) bool {
	for _, x := range list {
		if x == who {
			return true
		}
	}
	return false
}

func add(list []address, who address, most int) []address {
	if !who.IsValid() {
		panic("invalid address")
	}
	if has(list, who) {
		return list
	}
	if len(list) >= most {
		panic("the list is full")
	}
	return append(list, who)
}

func without(list []address, who address) []address {
	out := []address{}
	for _, x := range list {
		if x != who {
			out = append(out, x)
		}
	}
	return out
}

func split(s string) []address {
	out := []address{}
	for s != "" {
		i := 0
		for i < len(s) && s[i] != ',' {
			i++
		}
		out = append(out, address(s[:i]))
		if i == len(s) {
			break
		}
		s = s[i+1:]
	}
	return out
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }
