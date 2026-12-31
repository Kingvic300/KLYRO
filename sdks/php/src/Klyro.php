<?php

declare(strict_types=1);

namespace Klyro;

/**
 * Klyro Connect for your server: take naira, pay out, swap coins and move USDC between chains.
 * Every call returns the API's JSON as an array. Keep the API key on your server.
 */
final class Klyro
{
    public const VERSION = '0.1.0';

    /** The key can be left out for the bridge calls, which need none. */
    public function __construct(
        #[\SensitiveParameter] private readonly string $apiKey = '',
        private readonly string $apiUrl = 'https://api.klyro.usestakesync.xyz',
        private readonly int $timeout = 30,
    ) {
    }

    /** Any route, for one this version has no method for. */
    public function request(string $method, string $path, array $query = [], array $body = []): array
    {
        $q = http_build_query(array_filter($query, static fn ($v) => $v !== null));
        $headers = ['content-type: application/json', 'user-agent: klyro-php/' . self::VERSION];
        if ($this->apiKey !== '') {
            $headers[] = 'x-klyro-key: ' . $this->apiKey;
        }
        // Redirects stay off: one would carry the API key to another address.
        $options = [CURLOPT_URL => rtrim($this->apiUrl, '/') . $path . ($q === '' ? '' : "?$q"), CURLOPT_CUSTOMREQUEST => $method, CURLOPT_HTTPHEADER => $headers, CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false, CURLOPT_TIMEOUT => $this->timeout];
        if ($method !== 'GET') {
            $options[CURLOPT_POSTFIELDS] = json_encode((object) $body, JSON_THROW_ON_ERROR);
        }
        $c = curl_init();
        curl_setopt_array($c, $options);
        $raw = curl_exec($c);
        if ($raw === false) {
            throw new KlyroException(0, 'network', 'Could not reach Klyro: ' . curl_error($c));
        }
        $status = (int) curl_getinfo($c, CURLINFO_RESPONSE_CODE);
        $json = json_decode($raw, true);
        if ($status < 200 || $status > 299) {
            throw new KlyroException($status, (string) ($json['code'] ?? 'error'), (string) ($json['error'] ?? "Klyro answered $status"));
        }
        if (!is_array($json)) {
            throw new KlyroException(0, 'network', 'Klyro sent an answer that is not JSON.');
        }
        return $json;
    }

    /** True when the X-Klyro-Signature header matches the raw body. Check it before you parse the body. */
    public static function verifyWebhook(string $rawBody, ?string $header, #[\SensitiveParameter] string $secret, int $toleranceSecs = 300): bool
    {
        $parts = [];
        foreach (explode(',', $header ?? '') as $p) {
            [$k, $v] = array_pad(explode('=', $p, 2), 2, '');
            $parts[$k] = $v;
        }
        $t = $parts['t'] ?? '';
        if (!ctype_digit($t) || abs(time() - (int) $t) > $toleranceSecs) {
            return false;
        }
        return hash_equals(hash_hmac('sha256', "$t.$rawBody", $secret), $parts['v1'] ?? '');
    }

    // BEGIN GENERATED (sdks/generate.py)
    /** Asks someone with a Klyro account for USDC or XLM. Send them to `url`. */
    public function createPaymentRequest(array $body): array
    {
        return $this->request('POST', '/v1/connect/payment-requests', [], $body);
    }

    /** One payment request and whether it was paid. */
    public function getPaymentRequest(string $id): array
    {
        return $this->request('GET', '/v1/connect/payment-requests/' . rawurlencode($id));
    }

    /** The requests a transaction paid: query `paidTx`. */
    public function findPaymentRequests(array $query): array
    {
        return $this->request('GET', '/v1/connect/payment-requests', $query);
    }

    /** Refunds a paid request: fund `deposit` and Klyro delivers it. */
    public function refundPaymentRequest(string $id, array $body): array
    {
        return $this->request('POST', '/v1/connect/payment-requests/' . rawurlencode($id) . '/refunds', [], $body);
    }

    /** The refunds of one payment request. */
    public function listRefunds(string $id): array
    {
        return $this->request('GET', '/v1/connect/payment-requests/' . rawurlencode($id) . '/refunds');
    }

    /** A cash-out your app opened in the Klyro popup. */
    public function getCashout(string $id): array
    {
        return $this->request('GET', '/v1/connect/cashouts/' . rawurlencode($id));
    }

    /** Whether an address or username is a Klyro account, and what it can receive. */
    public function lookupAccount(string $address): array
    {
        return $this->request('GET', '/v1/connect/accounts/' . rawurlencode($address));
    }

    /** Pays a Klyro user: fund `deposit` and Klyro delivers it. */
    public function createKlyroPayout(array $body): array
    {
        return $this->request('POST', '/v1/connect/payouts/klyro', [], $body);
    }

    /** One payout to a Klyro user. */
    public function getKlyroPayout(string $id): array
    {
        return $this->request('GET', '/v1/connect/payouts/klyro/' . rawurlencode($id));
    }

    /** Your payouts to Klyro users. */
    public function listKlyroPayouts(?string $customerRef = null, ?string $before = null): array
    {
        return $this->request('GET', '/v1/connect/payouts/klyro', ['customerRef' => $customerRef, 'before' => $before]);
    }

    /** Every network Klyro runs, and what each can do now. */
    public function networks(): array
    {
        return $this->request('GET', '/v1/connect/networks');
    }

    /** Every coin that can be sent on its own network now. */
    public function transferAssets(): array
    {
        return $this->request('GET', '/v1/connect/transfers/assets');
    }

    /** An unsigned transfer of one coin on its own network, for the sender to sign and send: `chain`, `asset`, `amount`, `sender`, `recipient`. */
    public function createTransfer(array $body): array
    {
        return $this->request('POST', '/v1/connect/transfers', [], $body);
    }

    /** What a transaction did: its `state`, whether it is `final`, and who `received` what. */
    public function getTransfer(string $chain, string $hash): array
    {
        return $this->request('GET', '/v1/connect/transfers/' . rawurlencode($chain) . '/' . rawurlencode($hash));
    }

    /** Asks to be paid in one coin on its own network, straight to your address: `chain`, `asset`, `amount`, `address`, `payer`. */
    public function createReceive(array $body): array
    {
        return $this->request('POST', '/v1/connect/receives', [], $body);
    }

    /** One receive request. */
    public function getReceive(string $id): array
    {
        return $this->request('GET', '/v1/connect/receives/' . rawurlencode($id));
    }

    /** Your receive requests. */
    public function listReceives(?string $customerRef = null, ?string $before = null): array
    {
        return $this->request('GET', '/v1/connect/receives', ['customerRef' => $customerRef, 'before' => $before]);
    }

    /** Names the transaction that paid (`txHash`). Klyro checks it and tells you when it is final. */
    public function submitReceivePayment(string $id, array $body): array
    {
        return $this->request('POST', '/v1/connect/receives/' . rawurlencode($id) . '/paid', [], $body);
    }

    /** Stops a receive request nobody has paid. */
    public function cancelReceive(string $id): array
    {
        return $this->request('POST', '/v1/connect/receives/' . rawurlencode($id) . '/cancel');
    }

    /** Every coin that can be swapped now. */
    public function swapAssets(): array
    {
        return $this->request('GET', '/v1/connect/swaps/assets');
    }

    /** What a swap would deliver. Opens nothing. */
    public function quoteSwap(array $body): array
    {
        return $this->request('POST', '/v1/connect/swaps/quote', [], $body);
    }

    /** Opens a swap: the user pays `swap.deposit` from their own wallet, or approves `swap.pay` from a Klyro account. */
    public function createSwap(array $body): array
    {
        return $this->request('POST', '/v1/connect/swaps', [], $body);
    }

    /** One swap. */
    public function getSwap(string $id): array
    {
        return $this->request('GET', '/v1/connect/swaps/' . rawurlencode($id));
    }

    /** Your swaps. */
    public function listSwaps(?string $customerRef = null, ?string $before = null): array
    {
        return $this->request('GET', '/v1/connect/swaps', ['customerRef' => $customerRef, 'before' => $before]);
    }

    /** Names the transaction that paid (`txHash`). Optional. */
    public function submitSwapDeposit(string $id, array $body): array
    {
        return $this->request('POST', '/v1/connect/swaps/' . rawurlencode($id) . '/deposit', [], $body);
    }

    /** Stops a swap nobody has paid. */
    public function cancelSwap(string $id): array
    {
        return $this->request('POST', '/v1/connect/swaps/' . rawurlencode($id) . '/cancel');
    }

    /** What can be bought: query `category` (airtime, data, electricity or cable). */
    public function billProducts(array $query): array
    {
        return $this->request('GET', '/v1/connect/bills/products', $query);
    }

    /** The name on a meter or smartcard: `productId`, `customerId`. */
    public function verifyBillCustomer(array $body): array
    {
        return $this->request('POST', '/v1/connect/bills/verify', [], $body);
    }

    /** Opens a bill. The user approves `pay`, or you fund `deposit`. */
    public function createBill(array $body): array
    {
        return $this->request('POST', '/v1/connect/bills', [], $body);
    }

    /** One bill, with its ways to pay while it is open. */
    public function getBill(string $id): array
    {
        return $this->request('GET', '/v1/connect/bills/' . rawurlencode($id));
    }

    /** Your bills. */
    public function listBills(?string $customerRef = null, ?string $before = null): array
    {
        return $this->request('GET', '/v1/connect/bills', ['customerRef' => $customerRef, 'before' => $before]);
    }

    /** Stops a bill nobody has paid. */
    public function cancelBill(string $id): array
    {
        return $this->request('POST', '/v1/connect/bills/' . rawurlencode($id) . '/cancel');
    }

    /** Proposes a payment that repeats. The user approves it once in the Klyro popup. */
    public function createSchedule(array $body): array
    {
        return $this->request('POST', '/v1/connect/schedules', [], $body);
    }

    /** One schedule and what it has paid. */
    public function getSchedule(string $id): array
    {
        return $this->request('GET', '/v1/connect/schedules/' . rawurlencode($id));
    }

    /** Your schedules. */
    public function listSchedules(?string $customerRef = null, ?string $before = null): array
    {
        return $this->request('GET', '/v1/connect/schedules', ['customerRef' => $customerRef, 'before' => $before]);
    }

    /** Stops a schedule: no more payments go out. */
    public function cancelSchedule(string $id): array
    {
        return $this->request('POST', '/v1/connect/schedules/' . rawurlencode($id) . '/cancel');
    }

    /** The balance of an account its owner shared with your app. */
    public function accountBalance(string $address): array
    {
        return $this->request('GET', '/v1/connect/accounts/' . rawurlencode($address) . '/balance');
    }

    /** Its address and balance on every network, if its owner agreed to show them all. */
    public function accountNetworks(string $address): array
    {
        return $this->request('GET', '/v1/connect/accounts/' . rawurlencode($address) . '/networks');
    }

    /** Its payments, newest first: query `before`, `limit`. */
    public function accountHistory(string $address, array $query): array
    {
        return $this->request('GET', '/v1/connect/accounts/' . rawurlencode($address) . '/history', $query);
    }

    /** Naira per USDC now, Klyro's fee and the limits. */
    public function nairaRate(): array
    {
        return $this->request('GET', '/v1/connect/naira/rate');
    }

    /** Every network and coin a naira order can be delivered as. */
    public function nairaNetworks(): array
    {
        return $this->request('GET', '/v1/connect/naira/networks');
    }

    /** What a naira order would deliver: `amountNgn`, `chain`, `address`, `asset`. */
    public function quoteNairaOrder(array $query): array
    {
        return $this->request('GET', '/v1/connect/naira/quote', $query);
    }

    /** Registers one of your users and checks their NIN, once. */
    public function verifyNairaCustomer(array $body): array
    {
        return $this->request('POST', '/v1/connect/naira/customers', [], $body);
    }

    /** Whether a user is verified. */
    public function getNairaCustomer(string $customerRef): array
    {
        return $this->request('GET', '/v1/connect/naira/customers/' . rawurlencode($customerRef));
    }

    /** Your user pays naira by bank transfer. `settle` says who gets the USDC: `chain` and `address`, or `to` set to `app` for your own account. */
    public function createNairaOrder(array $body): array
    {
        return $this->request('POST', '/v1/connect/naira/orders', [], $body);
    }

    /** One naira order. */
    public function getNairaOrder(string $id): array
    {
        return $this->request('GET', '/v1/connect/naira/orders/' . rawurlencode($id));
    }

    /** Your naira orders. */
    public function listNairaOrders(?string $customerRef = null, ?string $before = null): array
    {
        return $this->request('GET', '/v1/connect/naira/orders', ['customerRef' => $customerRef, 'before' => $before]);
    }

    /** Banks Klyro can pay out to. */
    public function nairaBanks(): array
    {
        return $this->request('GET', '/v1/connect/naira/banks');
    }

    /** The name on a bank account. Show it to your user before paying out. */
    public function verifyBank(array $body): array
    {
        return $this->request('POST', '/v1/connect/naira/verify-bank', [], $body);
    }

    /** Pays naira into a bank account: fund `deposit` with USDC, or with the coin in `from`. */
    public function createNairaPayout(array $body): array
    {
        return $this->request('POST', '/v1/connect/naira/payouts', [], $body);
    }

    /** Every coin on every network a naira payout can be paid with. */
    public function nairaPayoutNetworks(): array
    {
        return $this->request('GET', '/v1/connect/naira/payouts/networks');
    }

    /** What cashing out the coin in `from` would pay into a bank. */
    public function quoteNairaPayout(array $body): array
    {
        return $this->request('POST', '/v1/connect/naira/payouts/quote', [], $body);
    }

    /** One naira payout. */
    public function getNairaPayout(string $id): array
    {
        return $this->request('GET', '/v1/connect/naira/payouts/' . rawurlencode($id));
    }

    /** Calls off a payout opened with `from` whose coin was not sent. Send an empty body. */
    public function cancelNairaPayout(string $id, array $body): array
    {
        return $this->request('POST', '/v1/connect/naira/payouts/' . rawurlencode($id) . '/cancel', [], $body);
    }

    /** Your naira payouts. */
    public function listNairaPayouts(?string $customerRef = null, ?string $before = null): array
    {
        return $this->request('GET', '/v1/connect/naira/payouts', ['customerRef' => $customerRef, 'before' => $before]);
    }

    /** Checks a message signed with a Klyro account's passkey. */
    public function verifyMessage(array $body): array
    {
        return $this->request('POST', '/v1/connect/verify-message', [], $body);
    }

    /** Every pair of chains USDC can move between. */
    public function bridgeRoutes(): array
    {
        return $this->request('GET', '/v1/bridge/routes');
    }

    /** What moving USDC between two chains costs, and what arrives. */
    public function quoteBridge(array $body): array
    {
        return $this->request('POST', '/v1/bridge/quote', [], $body);
    }

    /** Unsigned transactions for the sender's own wallet. Moves nothing. */
    public function prepareBridgeTransfer(array $body): array
    {
        return $this->request('POST', '/v1/bridge/transfers', [], $body);
    }

    /** Where a transfer is: the chain it left and the hash of its burn, or its `follow` values. */
    public function bridgeStatus(string $chain, string $id): array
    {
        return $this->request('GET', '/v1/bridge/transfers/' . rawurlencode($chain) . '/' . rawurlencode($id));
    }

    /** The unsigned last step of a transfer that is waiting to be claimed. */
    public function claimBridgeTransfer(string $chain, string $id, array $body): array
    {
        return $this->request('POST', '/v1/bridge/transfers/' . rawurlencode($chain) . '/' . rawurlencode($id) . '/claim', [], $body);
    }
    // END GENERATED
}
