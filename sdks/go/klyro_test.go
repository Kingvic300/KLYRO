package klyro

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestCalls(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/connect/swaps/missing" {
			w.WriteHeader(404)
			io.WriteString(w, `{"error":"No such swap for this app.","code":"not_found"}`)
			return
		}
		b, _ := io.ReadAll(r.Body)
		json.NewEncoder(w).Encode(map[string]any{"path": r.URL.EscapedPath(), "query": r.URL.RawQuery, "key": r.Header.Get("x-klyro-key"), "body": string(b), "n": 1})
	}))
	defer s.Close()
	c, ctx := New("klyro_test_x"), context.Background()
	c.APIURL = s.URL
	r, err := c.CreateSwap(ctx, Params{"amount": "12.50"})
	if err != nil || r["body"] != `{"amount":"12.50"}` || r["key"] != "klyro_test_x" || r["n"] != json.Number("1") {
		t.Fatal(r, err)
	}
	if r, _ = c.GetNairaCustomer(ctx, "a/b c"); r["path"] != "/v1/connect/naira/customers/a%2Fb%20c" {
		t.Fatal(r)
	}
	if r, _ = c.ListSwaps(ctx, ""); r["query"] != "" {
		t.Fatal(r)
	}
	if r, _ = c.ListSwaps(ctx, "u&1"); r["query"] != "customerRef=u%261" {
		t.Fatal(r)
	}
	var e *Error
	if _, err = c.GetSwap(ctx, "missing"); !errors.As(err, &e) || e.Status != 404 || e.Code != "not_found" {
		t.Fatal(err)
	}
	c.APIURL = "http://127.0.0.1:9"
	if _, err = c.NairaRate(ctx); !errors.As(err, &e) || e.Code != "network" {
		t.Fatal(err)
	}
}

func TestVerifyWebhook(t *testing.T) {
	// python3 -c "import hmac;print(hmac.new(b'whsec', b'1700000000.{}', 'sha256').hexdigest())"
	const good = "t=1700000000,v1=7d44587dddbaf4c7f70fef20f48cd594834ffea1641e3ac227b84408298738af"
	at := time.Unix(1700000000, 0)
	for _, x := range []struct {
		body, header, secret string
		now                  time.Time
		want                 bool
	}{
		{"{}", good, "whsec", at, true},
		{"{ }", good, "whsec", at, false},
		{"{}", good, "other", at, false},
		{"{}", good, "whsec", at.Add(301 * time.Second), false},
		{"{}", "", "whsec", at, false},
	} {
		if got := verifyAt([]byte(x.body), x.header, x.secret, x.now, 5*time.Minute); got != x.want {
			t.Errorf("%+v: got %v", x, got)
		}
	}
}
