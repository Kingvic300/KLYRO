# Klyro for PHP

Take naira, pay out to Nigerian banks, swap coins and move USDC between chains, from your server.

```sh
composer require klyro/klyro
```

```php
use Klyro\Klyro;

$klyro = new Klyro(getenv('KLYRO_API_KEY'));
$request = $klyro->createPaymentRequest(['to' => 'G...', 'asset' => 'USDC', 'amount' => '12.50', 'idempotencyKey' => 'order-1042']);
echo $request['url']; // send the payer here

$quote = $klyro->quoteBridge(['from' => 'base', 'to' => 'arbitrum', 'amount' => '25'])['quote'];

// In your webhook route:
Klyro::verifyWebhook(file_get_contents('php://input'), $_SERVER['HTTP_X_KLYRO_SIGNATURE'] ?? null, getenv('KLYRO_WEBHOOK_SECRET'));
```

- Calls take and return the API's own JSON. Every route, field and error code is in the [docs](https://klyro.usestakesync.xyz/docs) and [llms.txt](https://klyro.usestakesync.xyz/llms.txt).
- Most calls need an API key: [request access](https://klyro.usestakesync.xyz/developers/apply). The bridge calls need none. Keep the key on your server.
- Amounts are text, such as `"12.50"`.
- A refused call raises `KlyroException` with `status`, `errorCode` and `getMessage()`. When the code is `network`, the call may still have gone through: send it again with the same `idempotencyKey`.
- Bridge transfers come back unsigned. The sender's own wallet signs them.

MIT licence.
