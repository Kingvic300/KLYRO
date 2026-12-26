# Klyro for Python

Take naira, pay out to Nigerian banks, swap coins and move USDC between chains, from your server.

```sh
pip install klyro-sdk
```

```python
import os
from klyro import Klyro, KlyroError, verify_webhook

klyro = Klyro(os.environ['KLYRO_API_KEY'])
request = klyro.create_payment_request({'to': 'G...', 'asset': 'USDC', 'amount': '12.50', 'idempotencyKey': 'order-1042'})
print(request['url'])  # send the payer here

quote = klyro.quote_bridge({'from': 'base', 'to': 'arbitrum', 'amount': '25'})['quote']

# In your webhook route, with the raw body:
verify_webhook(raw_body, headers['x-klyro-signature'], os.environ['KLYRO_WEBHOOK_SECRET'])
```

- Calls take and return the API's own JSON. Every route, field and error code is in the [docs](https://klyro.usestakesync.xyz/docs) and [llms.txt](https://klyro.usestakesync.xyz/llms.txt).
- Most calls need an API key: [request access](https://klyro.usestakesync.xyz/developers/apply). The bridge calls need none. Keep the key on your server.
- Amounts are text, such as `"12.50"`.
- A refused call raises `KlyroError` with `status`, `code` and `message`. When the code is `network`, the call may still have gone through: send it again with the same `idempotencyKey`.
- Bridge transfers come back unsigned. The sender's own wallet signs them.

MIT licence.
