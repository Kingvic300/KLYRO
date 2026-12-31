using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Klyro;

/// <summary>
/// Klyro refused a call, or could not be reached (Status 0, Code "network"). After a network error the call may still have gone
/// through: send it again with the same idempotencyKey.
/// </summary>
public sealed class KlyroException(int status, string code, string message, Exception? inner = null) : Exception(message, inner)
{
    /// <summary>The HTTP status, or 0 when Klyro could not be reached.</summary>
    public int Status { get; } = status;
    /// <summary>What went wrong, such as "insufficient_balance". Codes are never renamed.</summary>
    public string Code { get; } = code;
}

/// <summary>
/// Klyro Connect for your server: take naira, pay out, swap coins and move USDC between chains.
/// Every call returns the API's JSON. Safe to share between threads. Keep the API key on your server.
/// </summary>
public sealed class KlyroClient
{
    /// <summary>The version of this library.</summary>
    public const string Version = "0.1.0";

    // A redirect would carry the API key to another address, so none is followed.
    private static readonly HttpClient Shared = new(new SocketsHttpHandler { AllowAutoRedirect = false, PooledConnectionLifetime = TimeSpan.FromMinutes(5) }) { Timeout = TimeSpan.FromSeconds(30) };
    private readonly string _key;
    private readonly string _api;

    /// <param name="apiKey">Your key, or "" for the bridge calls, which need none.</param>
    /// <param name="apiUrl">Another address for the API, for tests.</param>
    public KlyroClient(string apiKey = "", string apiUrl = "https://api.klyro.usestakesync.xyz")
    {
        _key = apiKey;
        _api = apiUrl.TrimEnd('/');
    }

    /// <summary>Any route, for one this version has no method for.</summary>
    public async Task<JsonObject> RequestAsync(string method, string path, IDictionary<string, string?>? query = null, object? body = null, CancellationToken cancel = default)
    {
        var q = string.Join('&', (query ?? new Dictionary<string, string?>()).Where(x => x.Value is not null).Select(x => $"{Seg(x.Key)}={Seg(x.Value!)}"));
        using var req = new HttpRequestMessage(new HttpMethod(method), _api + path + (q == "" ? "" : "?" + q));
        req.Headers.TryAddWithoutValidation("user-agent", "klyro-dotnet/" + Version);
        if (_key != "") req.Headers.Add("x-klyro-key", _key);
        if (method != "GET") req.Content = new StringContent(JsonSerializer.Serialize(body ?? new { }), Encoding.UTF8, "application/json");
        int status;
        string raw;
        try
        {
            using var res = await Shared.SendAsync(req, cancel).ConfigureAwait(false);
            status = (int)res.StatusCode;
            raw = await res.Content.ReadAsStringAsync(cancel).ConfigureAwait(false);
        }
        catch (Exception e) when (e is HttpRequestException or IOException || (e is TaskCanceledException && !cancel.IsCancellationRequested))
        {
            throw new KlyroException(0, "network", "Could not reach Klyro: " + e.Message, e);
        }
        JsonObject? json = null;
        try { json = JsonNode.Parse(raw) as JsonObject; }
        catch (JsonException) { }
        if (status is < 200 or > 299) throw new KlyroException(status, json?["code"]?.ToString() ?? "error", json?["error"]?.ToString() ?? $"Klyro answered {status}");
        return json ?? throw new KlyroException(0, "network", "Klyro sent an answer that is not JSON.");
    }

    /// <summary>True when the X-Klyro-Signature header matches the raw body. Check it before you parse the body.</summary>
    public static bool VerifyWebhook(byte[] rawBody, string? header, string secret, int toleranceSecs = 300)
    {
        string t = "", v1 = "";
        foreach (var p in (header ?? "").Split(','))
        {
            if (p.StartsWith("t=", StringComparison.Ordinal)) t = p[2..];
            else if (p.StartsWith("v1=", StringComparison.Ordinal)) v1 = p[3..];
        }
        if (!long.TryParse(t, NumberStyles.None, CultureInfo.InvariantCulture, out var at) || Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - at) > toleranceSecs) return false;
        var want = Convert.ToHexString(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(t + ".").Concat(rawBody).ToArray())).ToLowerInvariant();
        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(want), Encoding.UTF8.GetBytes(v1));
    }

    private static string Seg(string v) => Uri.EscapeDataString(v);

    // BEGIN GENERATED (sdks/generate.py)
    /// <summary>Asks someone with a Klyro account for USDC or XLM. Send them to `url`.</summary>
    public Task<JsonObject> CreatePaymentRequestAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/payment-requests", null, body, cancel);

    /// <summary>One payment request and whether it was paid.</summary>
    public Task<JsonObject> GetPaymentRequestAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/payment-requests/{Seg(id)}", null, null, cancel);

    /// <summary>The requests a transaction paid: query `paidTx`.</summary>
    public Task<JsonObject> FindPaymentRequestsAsync(IDictionary<string, string?> query, CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/payment-requests", query, null, cancel);

    /// <summary>Refunds a paid request: fund `deposit` and Klyro delivers it.</summary>
    public Task<JsonObject> RefundPaymentRequestAsync(string id, object body, CancellationToken cancel = default) =>
        RequestAsync("POST", $"/v1/connect/payment-requests/{Seg(id)}/refunds", null, body, cancel);

    /// <summary>The refunds of one payment request.</summary>
    public Task<JsonObject> ListRefundsAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/payment-requests/{Seg(id)}/refunds", null, null, cancel);

    /// <summary>A cash-out your app opened in the Klyro popup.</summary>
    public Task<JsonObject> GetCashoutAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/cashouts/{Seg(id)}", null, null, cancel);

    /// <summary>Whether an address or username is a Klyro account, and what it can receive.</summary>
    public Task<JsonObject> LookupAccountAsync(string address, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/accounts/{Seg(address)}", null, null, cancel);

    /// <summary>Pays a Klyro user: fund `deposit` and Klyro delivers it.</summary>
    public Task<JsonObject> CreateKlyroPayoutAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/payouts/klyro", null, body, cancel);

    /// <summary>One payout to a Klyro user.</summary>
    public Task<JsonObject> GetKlyroPayoutAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/payouts/klyro/{Seg(id)}", null, null, cancel);

    /// <summary>Your payouts to Klyro users.</summary>
    public Task<JsonObject> ListKlyroPayoutsAsync(string? customerRef = null, string? before = null, CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/payouts/klyro", new Dictionary<string, string?> { ["customerRef"] = customerRef, ["before"] = before }, null, cancel);

    /// <summary>Every network Klyro runs, and what each can do now.</summary>
    public Task<JsonObject> NetworksAsync(CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/networks", null, null, cancel);

    /// <summary>Every coin that can be sent on its own network now.</summary>
    public Task<JsonObject> TransferAssetsAsync(CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/transfers/assets", null, null, cancel);

    /// <summary>An unsigned transfer of one coin on its own network, for the sender to sign and send: `chain`, `asset`, `amount`, `sender`, `recipient`.</summary>
    public Task<JsonObject> CreateTransferAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/transfers", null, body, cancel);

    /// <summary>What a transaction did: its `state`, whether it is `final`, and who `received` what.</summary>
    public Task<JsonObject> GetTransferAsync(string chain, string hash, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/transfers/{Seg(chain)}/{Seg(hash)}", null, null, cancel);

    /// <summary>Asks to be paid in one coin on its own network, straight to your address: `chain`, `asset`, `amount`, `address`, `payer`.</summary>
    public Task<JsonObject> CreateReceiveAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/receives", null, body, cancel);

    /// <summary>One receive request.</summary>
    public Task<JsonObject> GetReceiveAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/receives/{Seg(id)}", null, null, cancel);

    /// <summary>Your receive requests.</summary>
    public Task<JsonObject> ListReceivesAsync(string? customerRef = null, string? before = null, CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/receives", new Dictionary<string, string?> { ["customerRef"] = customerRef, ["before"] = before }, null, cancel);

    /// <summary>Names the transaction that paid (`txHash`). Klyro checks it and tells you when it is final.</summary>
    public Task<JsonObject> SubmitReceivePaymentAsync(string id, object body, CancellationToken cancel = default) =>
        RequestAsync("POST", $"/v1/connect/receives/{Seg(id)}/paid", null, body, cancel);

    /// <summary>Stops a receive request nobody has paid.</summary>
    public Task<JsonObject> CancelReceiveAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("POST", $"/v1/connect/receives/{Seg(id)}/cancel", null, null, cancel);

    /// <summary>Every coin that can be swapped now.</summary>
    public Task<JsonObject> SwapAssetsAsync(CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/swaps/assets", null, null, cancel);

    /// <summary>What a swap would deliver. Opens nothing.</summary>
    public Task<JsonObject> QuoteSwapAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/swaps/quote", null, body, cancel);

    /// <summary>Opens a swap: the user pays `swap.deposit` from their own wallet, or approves `swap.pay` from a Klyro account.</summary>
    public Task<JsonObject> CreateSwapAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/swaps", null, body, cancel);

    /// <summary>One swap.</summary>
    public Task<JsonObject> GetSwapAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/swaps/{Seg(id)}", null, null, cancel);

    /// <summary>Your swaps.</summary>
    public Task<JsonObject> ListSwapsAsync(string? customerRef = null, string? before = null, CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/swaps", new Dictionary<string, string?> { ["customerRef"] = customerRef, ["before"] = before }, null, cancel);

    /// <summary>Names the transaction that paid (`txHash`). Optional.</summary>
    public Task<JsonObject> SubmitSwapDepositAsync(string id, object body, CancellationToken cancel = default) =>
        RequestAsync("POST", $"/v1/connect/swaps/{Seg(id)}/deposit", null, body, cancel);

    /// <summary>Stops a swap nobody has paid.</summary>
    public Task<JsonObject> CancelSwapAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("POST", $"/v1/connect/swaps/{Seg(id)}/cancel", null, null, cancel);

    /// <summary>What can be bought: query `category` (airtime, data, electricity or cable).</summary>
    public Task<JsonObject> BillProductsAsync(IDictionary<string, string?> query, CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/bills/products", query, null, cancel);

    /// <summary>The name on a meter or smartcard: `productId`, `customerId`.</summary>
    public Task<JsonObject> VerifyBillCustomerAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/bills/verify", null, body, cancel);

    /// <summary>Opens a bill. The user approves `pay`, or you fund `deposit`.</summary>
    public Task<JsonObject> CreateBillAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/bills", null, body, cancel);

    /// <summary>One bill, with its ways to pay while it is open.</summary>
    public Task<JsonObject> GetBillAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/bills/{Seg(id)}", null, null, cancel);

    /// <summary>Your bills.</summary>
    public Task<JsonObject> ListBillsAsync(string? customerRef = null, string? before = null, CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/bills", new Dictionary<string, string?> { ["customerRef"] = customerRef, ["before"] = before }, null, cancel);

    /// <summary>Stops a bill nobody has paid.</summary>
    public Task<JsonObject> CancelBillAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("POST", $"/v1/connect/bills/{Seg(id)}/cancel", null, null, cancel);

    /// <summary>Proposes a payment that repeats. The user approves it once in the Klyro popup.</summary>
    public Task<JsonObject> CreateScheduleAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/schedules", null, body, cancel);

    /// <summary>One schedule and what it has paid.</summary>
    public Task<JsonObject> GetScheduleAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/schedules/{Seg(id)}", null, null, cancel);

    /// <summary>Your schedules.</summary>
    public Task<JsonObject> ListSchedulesAsync(string? customerRef = null, string? before = null, CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/schedules", new Dictionary<string, string?> { ["customerRef"] = customerRef, ["before"] = before }, null, cancel);

    /// <summary>Stops a schedule: no more payments go out.</summary>
    public Task<JsonObject> CancelScheduleAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("POST", $"/v1/connect/schedules/{Seg(id)}/cancel", null, null, cancel);

    /// <summary>The balance of an account its owner shared with your app.</summary>
    public Task<JsonObject> AccountBalanceAsync(string address, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/accounts/{Seg(address)}/balance", null, null, cancel);

    /// <summary>Its address and balance on every network, if its owner agreed to show them all.</summary>
    public Task<JsonObject> AccountNetworksAsync(string address, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/accounts/{Seg(address)}/networks", null, null, cancel);

    /// <summary>Its payments, newest first: query `before`, `limit`.</summary>
    public Task<JsonObject> AccountHistoryAsync(string address, IDictionary<string, string?> query, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/accounts/{Seg(address)}/history", query, null, cancel);

    /// <summary>Naira per USDC now, Klyro's fee and the limits.</summary>
    public Task<JsonObject> NairaRateAsync(CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/naira/rate", null, null, cancel);

    /// <summary>Every network and coin a naira order can be delivered as.</summary>
    public Task<JsonObject> NairaNetworksAsync(CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/naira/networks", null, null, cancel);

    /// <summary>What a naira order would deliver: `amountNgn`, `chain`, `address`, `asset`.</summary>
    public Task<JsonObject> QuoteNairaOrderAsync(IDictionary<string, string?> query, CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/naira/quote", query, null, cancel);

    /// <summary>Registers one of your users and checks their NIN, once.</summary>
    public Task<JsonObject> VerifyNairaCustomerAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/naira/customers", null, body, cancel);

    /// <summary>Whether a user is verified.</summary>
    public Task<JsonObject> GetNairaCustomerAsync(string customerRef, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/naira/customers/{Seg(customerRef)}", null, null, cancel);

    /// <summary>Your user pays naira by bank transfer. `settle` says who gets the USDC: `chain` and `address`, or `to` set to `app` for your own account.</summary>
    public Task<JsonObject> CreateNairaOrderAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/naira/orders", null, body, cancel);

    /// <summary>One naira order.</summary>
    public Task<JsonObject> GetNairaOrderAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/naira/orders/{Seg(id)}", null, null, cancel);

    /// <summary>Your naira orders.</summary>
    public Task<JsonObject> ListNairaOrdersAsync(string? customerRef = null, string? before = null, CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/naira/orders", new Dictionary<string, string?> { ["customerRef"] = customerRef, ["before"] = before }, null, cancel);

    /// <summary>Banks Klyro can pay out to.</summary>
    public Task<JsonObject> NairaBanksAsync(CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/naira/banks", null, null, cancel);

    /// <summary>The name on a bank account. Show it to your user before paying out.</summary>
    public Task<JsonObject> VerifyBankAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/naira/verify-bank", null, body, cancel);

    /// <summary>Pays naira into a bank account: fund `deposit` with USDC, or with the coin in `from`.</summary>
    public Task<JsonObject> CreateNairaPayoutAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/naira/payouts", null, body, cancel);

    /// <summary>Every coin on every network a naira payout can be paid with.</summary>
    public Task<JsonObject> NairaPayoutNetworksAsync(CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/naira/payouts/networks", null, null, cancel);

    /// <summary>What cashing out the coin in `from` would pay into a bank.</summary>
    public Task<JsonObject> QuoteNairaPayoutAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/naira/payouts/quote", null, body, cancel);

    /// <summary>One naira payout.</summary>
    public Task<JsonObject> GetNairaPayoutAsync(string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/connect/naira/payouts/{Seg(id)}", null, null, cancel);

    /// <summary>Calls off a payout opened with `from` whose coin was not sent. Send an empty body.</summary>
    public Task<JsonObject> CancelNairaPayoutAsync(string id, object body, CancellationToken cancel = default) =>
        RequestAsync("POST", $"/v1/connect/naira/payouts/{Seg(id)}/cancel", null, body, cancel);

    /// <summary>Your naira payouts.</summary>
    public Task<JsonObject> ListNairaPayoutsAsync(string? customerRef = null, string? before = null, CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/connect/naira/payouts", new Dictionary<string, string?> { ["customerRef"] = customerRef, ["before"] = before }, null, cancel);

    /// <summary>Checks a message signed with a Klyro account's passkey.</summary>
    public Task<JsonObject> VerifyMessageAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/connect/verify-message", null, body, cancel);

    /// <summary>Every pair of chains USDC can move between.</summary>
    public Task<JsonObject> BridgeRoutesAsync(CancellationToken cancel = default) =>
        RequestAsync("GET", "/v1/bridge/routes", null, null, cancel);

    /// <summary>What moving USDC between two chains costs, and what arrives.</summary>
    public Task<JsonObject> QuoteBridgeAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/bridge/quote", null, body, cancel);

    /// <summary>Unsigned transactions for the sender's own wallet. Moves nothing.</summary>
    public Task<JsonObject> PrepareBridgeTransferAsync(object body, CancellationToken cancel = default) =>
        RequestAsync("POST", "/v1/bridge/transfers", null, body, cancel);

    /// <summary>Where a transfer is: the chain it left and the hash of its burn, or its `follow` values.</summary>
    public Task<JsonObject> BridgeStatusAsync(string chain, string id, CancellationToken cancel = default) =>
        RequestAsync("GET", $"/v1/bridge/transfers/{Seg(chain)}/{Seg(id)}", null, null, cancel);

    /// <summary>The unsigned last step of a transfer that is waiting to be claimed.</summary>
    public Task<JsonObject> ClaimBridgeTransferAsync(string chain, string id, object body, CancellationToken cancel = default) =>
        RequestAsync("POST", $"/v1/bridge/transfers/{Seg(chain)}/{Seg(id)}/claim", null, body, cancel);
    // END GENERATED
}
