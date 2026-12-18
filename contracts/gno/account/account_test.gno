package account

import (
	"chain"
	"chain/banker"
	"testing"
	"time"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
)

// testing.SetRealm counts only in the function that calls it, so each test sets who is calling.
var (
	owner  = testutils.TestAddress("owner")
	friend = testutils.TestAddress("friend")
	thief  = testutils.TestAddress("thief")
	g1     = testutils.TestAddress("g1")
	g2     = testutils.TestAddress("g2")
	g3     = testutils.TestAddress("g3")
	fresh  = testutils.TestAddress("fresh")
	app    = testutils.TestAddress("app")
	id     = string(owner)
)

func later(secs int64) {
	ctx := testing.GetContext()
	ctx.Time = ctx.Time.Add(time.Duration(secs) * time.Second)
	testing.SetContext(ctx)
}

// start is a new account with 1000 ugnot, at noon.
func start(cur realm) {
	accounts.Remove(id)
	ctx := testing.GetContext()
	ctx.Time = time.Unix(100*day+day/2, 0)
	testing.SetContext(ctx)
	testing.SetRealm(testing.NewUserRealm(owner))
	Create(cross(cur))
	testing.IssueCoins(chain.PackageAddress("gno.land/r/g1lxenalmd6l6rp2jxe0zrtfgms5qz9delkfxkh6/klyro/account"), chain.Coins{{denom, 1000}})
	// A deposit counts only as a direct call, which a helper is not: TestMoney makes a real one.
	get(id).balance = 1000
}

func guarded(cur realm) {
	start(cur)
	testing.SetRealm(testing.NewUserRealm(owner))
	SetRecovery(cross(cur), id, string(g1)+","+string(g2)+","+string(g3), 2, 3600)
}

func refused(cur realm, t *testing.T, why string, f func()) {
	t.Helper()
	uassert.AbortsWithMessage(t, cur, why, f)
}

func TestMoney(cur realm, t *testing.T) {
	start(cur)
	testing.SetRealm(testing.NewUserRealm(owner))
	testing.IssueCoins(cur.Address(), chain.Coins{{denom, 50}})
	testing.SetOriginSend(chain.Coins{{denom, 50}})
	Deposit(cross(cur), id)
	uassert.Equal(t, int64(1050), Balance(id))
	refused(cur, t, "invalid non-origin call", func() { Deposit(cross(cur), id) })
	testing.SetOriginSend(nil)
	Send(cross(cur), id, friend, 350)
	uassert.Equal(t, int64(350), banker.NewReadonlyBanker().GetCoins(friend).AmountOf(denom))
	uassert.Equal(t, int64(700), Balance(id))
	refused(cur, t, "not enough GNOT", func() { Send(cross(cur), id, friend, 701) })
	refused(cur, t, "invalid amount", func() { Send(cross(cur), id, friend, 0) })
	refused(cur, t, "invalid amount", func() { Send(cross(cur), id, friend, -5) })
	refused(cur, t, "invalid recipient", func() { Send(cross(cur), id, "g1nope", 1) })
	refused(cur, t, "you already have an account", func() { Create(cross(cur)) })
	testing.SetRealm(testing.NewUserRealm(thief))
	refused(cur, t, "not an owner", func() { Send(cross(cur), id, thief, 1) })
	refused(cur, t, "not an owner", func() { AddOwner(cross(cur), id, thief) })
	refused(cur, t, "not an owner", func() { SetLimit(cross(cur), id, 1, 1) })
	refused(cur, t, "no such account", func() { Send(cross(cur), string(thief), thief, 1) })
	uassert.Equal(t, int64(700), Balance(id))
}

func TestAccountsAreApart(cur realm, t *testing.T) {
	start(cur)
	testing.SetRealm(testing.NewUserRealm(owner))
	testing.SetRealm(testing.NewUserRealm(thief))
	if !accounts.Has(string(thief)) {
		Create(cross(cur))
	}
	refused(cur, t, "not enough GNOT", func() { Send(cross(cur), string(thief), thief, 1) })
}

func TestContractsAreRefused(cur realm, t *testing.T) {
	start(cur)
	testing.SetRealm(testing.NewUserRealm(owner))
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/demo/middle"))
	refused(cur, t, "a direct call only", func() { Send(cross(cur), id, thief, 1) })
	refused(cur, t, "a direct call only", func() { Unlock(cross(cur), id) })
}

func TestLimits(cur realm, t *testing.T) {
	start(cur)
	testing.SetRealm(testing.NewUserRealm(owner))
	SetLimit(cross(cur), id, 100, 150)
	refused(cur, t, "over the limit for one payment", func() { Send(cross(cur), id, friend, 101) })
	Send(cross(cur), id, friend, 100)
	refused(cur, t, "over the daily limit", func() { Send(cross(cur), id, friend, 51) })
	Send(cross(cur), id, friend, 50)
	SetLimit(cross(cur), id, 60, 60)
	refused(cur, t, "over the daily limit", func() { Send(cross(cur), id, friend, 1) })
	RemoveLimit(cross(cur), id)
	SetLimit(cross(cur), id, 100, 150)
	refused(cur, t, "over the daily limit", func() { Send(cross(cur), id, friend, 1) })
	later(day)
	Send(cross(cur), id, friend, 100)
	refused(cur, t, "invalid limit", func() { SetLimit(cross(cur), id, 5, 4) })
}

func TestAllowlistAndLock(cur realm, t *testing.T) {
	guarded(cur)
	testing.SetRealm(testing.NewUserRealm(owner))
	Allow(cross(cur), id, friend)
	SetAllowlist(cross(cur), id, true)
	Send(cross(cur), id, friend, 5)
	refused(cur, t, "that address is not on the allowlist", func() { Send(cross(cur), id, thief, 5) })
	Disallow(cross(cur), id, friend)
	refused(cur, t, "that address is not on the allowlist", func() { Send(cross(cur), id, friend, 5) })
	SetAllowlist(cross(cur), id, false)
	testing.SetRealm(testing.NewUserRealm(thief))
	refused(cur, t, "not a guardian", func() { GuardianLock(cross(cur), id) })
	testing.SetRealm(testing.NewUserRealm(g1))
	GuardianLock(cross(cur), id)
	refused(cur, t, "not an owner", func() { Unlock(cross(cur), id) })
	testing.SetRealm(testing.NewUserRealm(owner))
	refused(cur, t, "this account is locked", func() { Send(cross(cur), id, friend, 5) })
	Unlock(cross(cur), id)
	Send(cross(cur), id, friend, 5)
}

func TestSessions(cur realm, t *testing.T) {
	start(cur)
	testing.SetRealm(testing.NewUserRealm(owner))
	until := time.Now().Unix() + 3600
	refused(cur, t, "invalid session", func() { CreateSession(cross(cur), id, app, 20, until+maxSession, friend) })
	CreateSession(cross(cur), id, app, 20, until, friend)
	testing.SetRealm(testing.NewUserRealm(app))
	Send(cross(cur), id, friend, 15)
	refused(cur, t, "outside what this session may do", func() { Send(cross(cur), id, friend, 6) })
	refused(cur, t, "outside what this session may do", func() { Send(cross(cur), id, thief, 1) })
	refused(cur, t, "not an owner", func() { SetLimit(cross(cur), id, 1000, 1000) })
	testing.SetRealm(testing.NewUserRealm(owner))
	SetLimit(cross(cur), id, 2, 100)
	testing.SetRealm(testing.NewUserRealm(app))
	refused(cur, t, "over the limit for one payment", func() { Send(cross(cur), id, friend, 3) })
	testing.SetRealm(testing.NewUserRealm(owner))
	RevokeSession(cross(cur), id, app)
	testing.SetRealm(testing.NewUserRealm(app))
	refused(cur, t, "not an owner", func() { Send(cross(cur), id, friend, 1) })
	testing.SetRealm(testing.NewUserRealm(owner))
	CreateSession(cross(cur), id, app, 20, until, "")
	later(3600)
	testing.SetRealm(testing.NewUserRealm(app))
	refused(cur, t, "outside what this session may do", func() { Send(cross(cur), id, friend, 1) })
}

func TestRecovery(cur realm, t *testing.T) {
	guarded(cur)
	testing.SetRealm(testing.NewUserRealm(owner))
	AddOwner(cross(cur), id, thief)
	CreateSession(cross(cur), id, app, 20, time.Now().Unix()+day, "")
	refused(cur, t, "not a guardian", func() { ApproveRecovery(cross(cur), id, owner) })
	testing.SetRealm(testing.NewUserRealm(g1))
	ApproveRecovery(cross(cur), id, thief)
	refused(cur, t, "you already approved", func() { ApproveRecovery(cross(cur), id, thief) })
	refused(cur, t, "no recovery is ready", func() { ExecuteRecovery(cross(cur), id) })
	testing.SetRealm(testing.NewUserRealm(g2))
	ApproveRecovery(cross(cur), id, fresh)
	uassert.Equal(t, int64(0), RecoveryAt(id))
	testing.SetRealm(testing.NewUserRealm(g1))
	ApproveRecovery(cross(cur), id, fresh)
	testing.SetRealm(testing.NewUserRealm(g3))
	refused(cur, t, "a recovery is already waiting", func() { ApproveRecovery(cross(cur), id, thief) })
	later(3599)
	refused(cur, t, "the wait is not over", func() { ExecuteRecovery(cross(cur), id) })
	later(1)
	testing.SetRealm(testing.NewUserRealm(friend))
	ExecuteRecovery(cross(cur), id)
	for _, x := range []address{owner, thief, app} {
		testing.SetRealm(testing.NewUserRealm(x))
		refused(cur, t, "not an owner", func() { Send(cross(cur), id, x, 1) })
	}
	testing.SetRealm(testing.NewUserRealm(fresh))
	Send(cross(cur), id, fresh, 1000)
	uassert.Equal(t, int64(0), Balance(id))
}

func TestOwnerCancelsRecovery(cur realm, t *testing.T) {
	guarded(cur)
	testing.SetRealm(testing.NewUserRealm(owner))
	testing.SetRealm(testing.NewUserRealm(g1))
	ApproveRecovery(cross(cur), id, thief)
	testing.SetRealm(testing.NewUserRealm(g2))
	ApproveRecovery(cross(cur), id, thief)
	testing.SetRealm(testing.NewUserRealm(owner))
	CancelRecovery(cross(cur), id)
	later(day)
	refused(cur, t, "no recovery is ready", func() { ExecuteRecovery(cross(cur), id) })
	refused(cur, t, "invalid recovery", func() { SetRecovery(cross(cur), id, string(g1)+","+string(g1), 2, 3600) })
	refused(cur, t, "invalid recovery", func() { SetRecovery(cross(cur), id, string(g1), 1, 60) })
	refused(cur, t, "the last owner stays", func() { RemoveOwner(cross(cur), id, owner) })
}
