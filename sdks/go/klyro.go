// Package klyro is Klyro Connect for your server: take naira, pay out, swap coins and move USDC between chains.
// Every call returns the API's JSON. Keep the API key on your server.
package klyro

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Version of this package.
const Version = "0.1.0"

// Params is a JSON body or a query. Amounts are text, such as "12.50".
type Params map[string]any

// Result is the API's JSON answer. Numbers are json.Number, so no digit is lost.
type Result map[string]any

// Error is a call Klyro refused, or one that could not reach it (Status 0, Code "network"). After a network error the
// call may still have gone through: send it again with the same idempotencyKey.
type Error struct {
	Status  int
	Code    string
	Message string
	Err     error
}

func (e *Error) Error() string { return "klyro: " + e.Message + " (" + e.Code + ")" }
func (e *Error) Unwrap() error { return e.Err }

// Client calls the API. Set HTTP to use your own http.Client.
type Client struct {
	APIURL string
	HTTP   *http.Client
	key    string
}

// New makes a client. apiKey can be empty for the bridge calls, which need none.
func New(apiKey string) *Client {
	return &Client{APIURL: "https://api.klyro.usestakesync.xyz", key: apiKey, HTTP: &http.Client{
		Timeout: 30 * time.Second,
		// A redirect would carry the API key to another address.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// page is a list's query. before is the id of the last item already seen.
func page(customerRef string, before []string) Params {
	p := Params{"customerRef": customerRef}
	if len(before) > 0 {
		p["before"] = before[0]
	}
	return p
}

// Request calls any route, for one this version has no method for.
func (c *Client) Request(ctx context.Context, method, path string, query, body Params) (Result, error) {
	u := strings.TrimRight(c.APIURL, "/") + path
	q := url.Values{}
	for k, v := range query {
		if s := fmt.Sprint(v); v != nil && s != "" {
			q.Set(k, s)
		}
	}
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	var in io.Reader
	if method != http.MethodGet {
		if body == nil {
			body = Params{}
		}
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		in = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, in)
	if err != nil {
		return nil, err
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("user-agent", "klyro-go/"+Version)
	if c.key != "" {
		req.Header.Set("x-klyro-key", c.key)
	}
	fail := func(err error) (Result, error) {
		return nil, &Error{Code: "network", Message: "could not reach Klyro: " + err.Error(), Err: err}
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return fail(err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	if err != nil {
		return fail(err)
	}
	out := Result{}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	bad := d.Decode(&out)
	if res.StatusCode < 200 || res.StatusCode > 299 {
		e := &Error{Status: res.StatusCode, Code: "error", Message: fmt.Sprintf("Klyro answered %d", res.StatusCode)}
		if s, ok := out["code"].(string); ok {
			e.Code = s
		}
		if s, ok := out["error"].(string); ok {
			e.Message = s
		}
		return nil, e
	}
	if bad != nil {
		return fail(bad)
	}
	return out, nil
}

// BEGIN GENERATED (sdks/generate.py)
// CreatePaymentRequest: asks someone with a Klyro account for USDC or XLM. Send them to `url`.
func (c *Client) CreatePaymentRequest(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/payment-requests", nil, body)
}

// GetPaymentRequest: one payment request and whether it was paid.
func (c *Client) GetPaymentRequest(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/payment-requests/"+url.PathEscape(id), nil, nil)
}

// FindPaymentRequests: the requests a transaction paid: query `paidTx`.
func (c *Client) FindPaymentRequests(ctx context.Context, query Params) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/payment-requests", query, nil)
}

// RefundPaymentRequest: refunds a paid request: fund `deposit` and Klyro delivers it.
func (c *Client) RefundPaymentRequest(ctx context.Context, id string, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/payment-requests/"+url.PathEscape(id)+"/refunds", nil, body)
}

// ListRefunds: the refunds of one payment request.
func (c *Client) ListRefunds(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/payment-requests/"+url.PathEscape(id)+"/refunds", nil, nil)
}

// GetCashout: a cash-out your app opened in the Klyro popup.
func (c *Client) GetCashout(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/cashouts/"+url.PathEscape(id), nil, nil)
}

// LookupAccount: whether an address or username is a Klyro account, and what it can receive.
func (c *Client) LookupAccount(ctx context.Context, address string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/accounts/"+url.PathEscape(address), nil, nil)
}

// CreateKlyroPayout: pays a Klyro user: fund `deposit` and Klyro delivers it.
func (c *Client) CreateKlyroPayout(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/payouts/klyro", nil, body)
}

// GetKlyroPayout: one payout to a Klyro user.
func (c *Client) GetKlyroPayout(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/payouts/klyro/"+url.PathEscape(id), nil, nil)
}

// ListKlyroPayouts: your payouts to Klyro users.
func (c *Client) ListKlyroPayouts(ctx context.Context, customerRef string, before ...string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/payouts/klyro", page(customerRef, before), nil)
}

// Networks: every network Klyro runs, and what each can do now.
func (c *Client) Networks(ctx context.Context) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/networks", nil, nil)
}

// TransferAssets: every coin that can be sent on its own network now.
func (c *Client) TransferAssets(ctx context.Context) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/transfers/assets", nil, nil)
}

// CreateTransfer: an unsigned transfer of one coin on its own network, for the sender to sign and send: `chain`, `asset`, `amount`, `sender`, `recipient`.
func (c *Client) CreateTransfer(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/transfers", nil, body)
}

// GetTransfer: what a transaction did: its `state`, whether it is `final`, and who `received` what.
func (c *Client) GetTransfer(ctx context.Context, chain string, hash string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/transfers/"+url.PathEscape(chain)+"/"+url.PathEscape(hash), nil, nil)
}

// CreateReceive: asks to be paid in one coin on its own network, straight to your address: `chain`, `asset`, `amount`, `address`, `payer`.
func (c *Client) CreateReceive(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/receives", nil, body)
}

// GetReceive: one receive request.
func (c *Client) GetReceive(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/receives/"+url.PathEscape(id), nil, nil)
}

// ListReceives: your receive requests.
func (c *Client) ListReceives(ctx context.Context, customerRef string, before ...string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/receives", page(customerRef, before), nil)
}

// SubmitReceivePayment: names the transaction that paid (`txHash`). Klyro checks it and tells you when it is final.
func (c *Client) SubmitReceivePayment(ctx context.Context, id string, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/receives/"+url.PathEscape(id)+"/paid", nil, body)
}

// CancelReceive: stops a receive request nobody has paid.
func (c *Client) CancelReceive(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/receives/"+url.PathEscape(id)+"/cancel", nil, nil)
}

// SwapAssets: every coin that can be swapped now.
func (c *Client) SwapAssets(ctx context.Context) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/swaps/assets", nil, nil)
}

// QuoteSwap: what a swap would deliver. Opens nothing.
func (c *Client) QuoteSwap(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/swaps/quote", nil, body)
}

// CreateSwap: opens a swap: the user pays `swap.deposit` from their own wallet, or approves `swap.pay` from a Klyro account.
func (c *Client) CreateSwap(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/swaps", nil, body)
}

// GetSwap: one swap.
func (c *Client) GetSwap(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/swaps/"+url.PathEscape(id), nil, nil)
}

// ListSwaps: your swaps.
func (c *Client) ListSwaps(ctx context.Context, customerRef string, before ...string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/swaps", page(customerRef, before), nil)
}

// SubmitSwapDeposit: names the transaction that paid (`txHash`). Optional.
func (c *Client) SubmitSwapDeposit(ctx context.Context, id string, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/swaps/"+url.PathEscape(id)+"/deposit", nil, body)
}

// CancelSwap: stops a swap nobody has paid.
func (c *Client) CancelSwap(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/swaps/"+url.PathEscape(id)+"/cancel", nil, nil)
}

// BillProducts: what can be bought: query `category` (airtime, data, electricity or cable).
func (c *Client) BillProducts(ctx context.Context, query Params) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/bills/products", query, nil)
}

// VerifyBillCustomer: the name on a meter or smartcard: `productId`, `customerId`.
func (c *Client) VerifyBillCustomer(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/bills/verify", nil, body)
}

// CreateBill: opens a bill. The user approves `pay`, or you fund `deposit`.
func (c *Client) CreateBill(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/bills", nil, body)
}

// GetBill: one bill, with its ways to pay while it is open.
func (c *Client) GetBill(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/bills/"+url.PathEscape(id), nil, nil)
}

// ListBills: your bills.
func (c *Client) ListBills(ctx context.Context, customerRef string, before ...string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/bills", page(customerRef, before), nil)
}

// CancelBill: stops a bill nobody has paid.
func (c *Client) CancelBill(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/bills/"+url.PathEscape(id)+"/cancel", nil, nil)
}

// CreateSchedule: proposes a payment that repeats. The user approves it once in the Klyro popup.
func (c *Client) CreateSchedule(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/schedules", nil, body)
}

// GetSchedule: one schedule and what it has paid.
func (c *Client) GetSchedule(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/schedules/"+url.PathEscape(id), nil, nil)
}

// ListSchedules: your schedules.
func (c *Client) ListSchedules(ctx context.Context, customerRef string, before ...string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/schedules", page(customerRef, before), nil)
}

// CancelSchedule: stops a schedule: no more payments go out.
func (c *Client) CancelSchedule(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/schedules/"+url.PathEscape(id)+"/cancel", nil, nil)
}

// AccountBalance: the balance of an account its owner shared with your app.
func (c *Client) AccountBalance(ctx context.Context, address string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/accounts/"+url.PathEscape(address)+"/balance", nil, nil)
}

// AccountNetworks: its address and balance on every network, if its owner agreed to show them all.
func (c *Client) AccountNetworks(ctx context.Context, address string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/accounts/"+url.PathEscape(address)+"/networks", nil, nil)
}

// AccountHistory: its payments, newest first: query `before`, `limit`.
func (c *Client) AccountHistory(ctx context.Context, address string, query Params) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/accounts/"+url.PathEscape(address)+"/history", query, nil)
}

// NairaRate: naira per USDC now, Klyro's fee and the limits.
func (c *Client) NairaRate(ctx context.Context) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/naira/rate", nil, nil)
}

// NairaNetworks: every network and coin a naira order can be delivered as.
func (c *Client) NairaNetworks(ctx context.Context) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/naira/networks", nil, nil)
}

// QuoteNairaOrder: what a naira order would deliver: `amountNgn`, `chain`, `address`, `asset`.
func (c *Client) QuoteNairaOrder(ctx context.Context, query Params) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/naira/quote", query, nil)
}

// VerifyNairaCustomer: registers one of your users and checks their NIN, once.
func (c *Client) VerifyNairaCustomer(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/naira/customers", nil, body)
}

// GetNairaCustomer: whether a user is verified.
func (c *Client) GetNairaCustomer(ctx context.Context, customerRef string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/naira/customers/"+url.PathEscape(customerRef), nil, nil)
}

// CreateNairaOrder: your user pays naira by bank transfer. `settle` says who gets the USDC: `chain` and `address`, or `to` set to `app` for your own account.
func (c *Client) CreateNairaOrder(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/naira/orders", nil, body)
}

// GetNairaOrder: one naira order.
func (c *Client) GetNairaOrder(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/naira/orders/"+url.PathEscape(id), nil, nil)
}

// ListNairaOrders: your naira orders.
func (c *Client) ListNairaOrders(ctx context.Context, customerRef string, before ...string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/naira/orders", page(customerRef, before), nil)
}

// NairaBanks: banks Klyro can pay out to.
func (c *Client) NairaBanks(ctx context.Context) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/naira/banks", nil, nil)
}

// VerifyBank: the name on a bank account. Show it to your user before paying out.
func (c *Client) VerifyBank(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/naira/verify-bank", nil, body)
}

// CreateNairaPayout: pays naira into a bank account: fund `deposit` with USDC, or with the coin in `from`.
func (c *Client) CreateNairaPayout(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/naira/payouts", nil, body)
}

// NairaPayoutNetworks: every coin on every network a naira payout can be paid with.
func (c *Client) NairaPayoutNetworks(ctx context.Context) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/naira/payouts/networks", nil, nil)
}

// QuoteNairaPayout: what cashing out the coin in `from` would pay into a bank.
func (c *Client) QuoteNairaPayout(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/naira/payouts/quote", nil, body)
}

// GetNairaPayout: one naira payout.
func (c *Client) GetNairaPayout(ctx context.Context, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/naira/payouts/"+url.PathEscape(id), nil, nil)
}

// CancelNairaPayout: calls off a payout opened with `from` whose coin was not sent. Send an empty body.
func (c *Client) CancelNairaPayout(ctx context.Context, id string, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/naira/payouts/"+url.PathEscape(id)+"/cancel", nil, body)
}

// ListNairaPayouts: your naira payouts.
func (c *Client) ListNairaPayouts(ctx context.Context, customerRef string, before ...string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/connect/naira/payouts", page(customerRef, before), nil)
}

// VerifyMessage: checks a message signed with a Klyro account's passkey.
func (c *Client) VerifyMessage(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/connect/verify-message", nil, body)
}

// BridgeRoutes: every pair of chains USDC can move between.
func (c *Client) BridgeRoutes(ctx context.Context) (Result, error) {
	return c.Request(ctx, "GET", "/v1/bridge/routes", nil, nil)
}

// QuoteBridge: what moving USDC between two chains costs, and what arrives.
func (c *Client) QuoteBridge(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/bridge/quote", nil, body)
}

// PrepareBridgeTransfer: unsigned transactions for the sender's own wallet. Moves nothing.
func (c *Client) PrepareBridgeTransfer(ctx context.Context, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/bridge/transfers", nil, body)
}

// BridgeStatus: where a transfer is: the chain it left and the hash of its burn, or its `follow` values.
func (c *Client) BridgeStatus(ctx context.Context, chain string, id string) (Result, error) {
	return c.Request(ctx, "GET", "/v1/bridge/transfers/"+url.PathEscape(chain)+"/"+url.PathEscape(id), nil, nil)
}

// ClaimBridgeTransfer: the unsigned last step of a transfer that is waiting to be claimed.
func (c *Client) ClaimBridgeTransfer(ctx context.Context, chain string, id string, body Params) (Result, error) {
	return c.Request(ctx, "POST", "/v1/bridge/transfers/"+url.PathEscape(chain)+"/"+url.PathEscape(id)+"/claim", nil, body)
}

// END GENERATED

// VerifyWebhook reports whether the X-Klyro-Signature header matches the raw body. Check it before you parse the body.
func VerifyWebhook(rawBody []byte, header, secret string) bool {
	return verifyAt(rawBody, header, secret, time.Now(), 5*time.Minute)
}

func verifyAt(rawBody []byte, header, secret string, now time.Time, tolerance time.Duration) bool {
	var ts, sig string
	for _, p := range strings.Split(header, ",") {
		if k, v, ok := strings.Cut(p, "="); ok && k == "t" {
			ts = v
		} else if ok && k == "v1" {
			sig = v
		}
	}
	t, err := strconv.ParseInt(ts, 10, 64)
	if err != nil || now.Sub(time.Unix(t, 0)).Abs() > tolerance {
		return false
	}
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(ts + "."))
	m.Write(rawBody)
	return hmac.Equal([]byte(hex.EncodeToString(m.Sum(nil))), []byte(sig))
}
