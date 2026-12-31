"""Klyro Connect for your server: take naira, pay out, swap coins and move USDC between chains.

Every call returns the API's JSON as a dict. No dependencies. Keep the API key on your server.
"""
import hashlib
import hmac
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional, Union

__all__ = ['Klyro', 'KlyroError', 'verify_webhook']
__version__ = '0.1.0'


class KlyroError(Exception):
    """Klyro refused a call, or could not be reached (`status` 0, `code` 'network').

    After a network error the call may still have gone through: send it again with the same idempotencyKey.
    """

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _seg(v: str) -> str:
    return urllib.parse.quote(str(v), safe='')


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the API key to another address."""

    def redirect_request(self, *_: Any) -> None:
        return None


class Klyro:
    def __init__(self, api_key: str = '', api_url: str = 'https://api.klyro.usestakesync.xyz', timeout: float = 30):
        """`api_key` can be left out for the bridge calls, which need none."""
        self._key, self._api, self._timeout = api_key, api_url.rstrip('/'), timeout
        self._open = urllib.request.build_opener(_NoRedirect).open

    def __repr__(self) -> str:
        return f'Klyro({self._api!r})'

    def request(self, method: str, path: str, query: Optional[dict] = None, body: Optional[dict] = None) -> dict:
        """Any route, for one this version has no method for."""
        q = urllib.parse.urlencode({k: v for k, v in (query or {}).items() if v is not None})
        data = None if method == 'GET' else json.dumps(body or {}).encode()
        headers = {'content-type': 'application/json', 'user-agent': f'klyro-python/{__version__}'}
        if self._key:
            headers['x-klyro-key'] = self._key
        req = urllib.request.Request(self._api + path + (f'?{q}' if q else ''), data=data, method=method, headers=headers)
        try:
            with self._open(req, timeout=self._timeout) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            try:
                j = json.loads(e.read())
            except ValueError:
                j = {}
            j = j if isinstance(j, dict) else {}
            raise KlyroError(e.code, j.get('code', 'error'), j.get('error', f'Klyro answered {e.code}')) from None
        except (OSError, ValueError) as e:
            raise KlyroError(0, 'network', f'Could not reach Klyro: {e}') from e

    # BEGIN GENERATED (sdks/generate.py)
    def create_payment_request(self, body: dict) -> dict:
        """Asks someone with a Klyro account for USDC or XLM. Send them to `url`."""
        return self.request('POST', '/v1/connect/payment-requests', body=body)

    def get_payment_request(self, id: str) -> dict:
        """One payment request and whether it was paid."""
        return self.request('GET', f'/v1/connect/payment-requests/{_seg(id)}')

    def find_payment_requests(self, query: dict) -> dict:
        """The requests a transaction paid: query `paidTx`."""
        return self.request('GET', '/v1/connect/payment-requests', query=query)

    def refund_payment_request(self, id: str, body: dict) -> dict:
        """Refunds a paid request: fund `deposit` and Klyro delivers it."""
        return self.request('POST', f'/v1/connect/payment-requests/{_seg(id)}/refunds', body=body)

    def list_refunds(self, id: str) -> dict:
        """The refunds of one payment request."""
        return self.request('GET', f'/v1/connect/payment-requests/{_seg(id)}/refunds')

    def get_cashout(self, id: str) -> dict:
        """A cash-out your app opened in the Klyro popup."""
        return self.request('GET', f'/v1/connect/cashouts/{_seg(id)}')

    def lookup_account(self, address: str) -> dict:
        """Whether an address or username is a Klyro account, and what it can receive."""
        return self.request('GET', f'/v1/connect/accounts/{_seg(address)}')

    def create_klyro_payout(self, body: dict) -> dict:
        """Pays a Klyro user: fund `deposit` and Klyro delivers it."""
        return self.request('POST', '/v1/connect/payouts/klyro', body=body)

    def get_klyro_payout(self, id: str) -> dict:
        """One payout to a Klyro user."""
        return self.request('GET', f'/v1/connect/payouts/klyro/{_seg(id)}')

    def list_klyro_payouts(self, customer_ref: Optional[str] = None, before: Optional[str] = None) -> dict:
        """Your payouts to Klyro users."""
        return self.request('GET', '/v1/connect/payouts/klyro', query={'customerRef': customer_ref, 'before': before})

    def networks(self) -> dict:
        """Every network Klyro runs, and what each can do now."""
        return self.request('GET', '/v1/connect/networks')

    def transfer_assets(self) -> dict:
        """Every coin that can be sent on its own network now."""
        return self.request('GET', '/v1/connect/transfers/assets')

    def create_transfer(self, body: dict) -> dict:
        """An unsigned transfer of one coin on its own network, for the sender to sign and send: `chain`, `asset`, `amount`, `sender`, `recipient`."""
        return self.request('POST', '/v1/connect/transfers', body=body)

    def get_transfer(self, chain: str, hash: str) -> dict:
        """What a transaction did: its `state`, whether it is `final`, and who `received` what."""
        return self.request('GET', f'/v1/connect/transfers/{_seg(chain)}/{_seg(hash)}')

    def create_receive(self, body: dict) -> dict:
        """Asks to be paid in one coin on its own network, straight to your address: `chain`, `asset`, `amount`, `address`, `payer`."""
        return self.request('POST', '/v1/connect/receives', body=body)

    def get_receive(self, id: str) -> dict:
        """One receive request."""
        return self.request('GET', f'/v1/connect/receives/{_seg(id)}')

    def list_receives(self, customer_ref: Optional[str] = None, before: Optional[str] = None) -> dict:
        """Your receive requests."""
        return self.request('GET', '/v1/connect/receives', query={'customerRef': customer_ref, 'before': before})

    def submit_receive_payment(self, id: str, body: dict) -> dict:
        """Names the transaction that paid (`txHash`). Klyro checks it and tells you when it is final."""
        return self.request('POST', f'/v1/connect/receives/{_seg(id)}/paid', body=body)

    def cancel_receive(self, id: str) -> dict:
        """Stops a receive request nobody has paid."""
        return self.request('POST', f'/v1/connect/receives/{_seg(id)}/cancel')

    def swap_assets(self) -> dict:
        """Every coin that can be swapped now."""
        return self.request('GET', '/v1/connect/swaps/assets')

    def quote_swap(self, body: dict) -> dict:
        """What a swap would deliver. Opens nothing."""
        return self.request('POST', '/v1/connect/swaps/quote', body=body)

    def create_swap(self, body: dict) -> dict:
        """Opens a swap: the user pays `swap.deposit` from their own wallet, or approves `swap.pay` from a Klyro account."""
        return self.request('POST', '/v1/connect/swaps', body=body)

    def get_swap(self, id: str) -> dict:
        """One swap."""
        return self.request('GET', f'/v1/connect/swaps/{_seg(id)}')

    def list_swaps(self, customer_ref: Optional[str] = None, before: Optional[str] = None) -> dict:
        """Your swaps."""
        return self.request('GET', '/v1/connect/swaps', query={'customerRef': customer_ref, 'before': before})

    def submit_swap_deposit(self, id: str, body: dict) -> dict:
        """Names the transaction that paid (`txHash`). Optional."""
        return self.request('POST', f'/v1/connect/swaps/{_seg(id)}/deposit', body=body)

    def cancel_swap(self, id: str) -> dict:
        """Stops a swap nobody has paid."""
        return self.request('POST', f'/v1/connect/swaps/{_seg(id)}/cancel')

    def bill_products(self, query: dict) -> dict:
        """What can be bought: query `category` (airtime, data, electricity or cable)."""
        return self.request('GET', '/v1/connect/bills/products', query=query)

    def verify_bill_customer(self, body: dict) -> dict:
        """The name on a meter or smartcard: `productId`, `customerId`."""
        return self.request('POST', '/v1/connect/bills/verify', body=body)

    def create_bill(self, body: dict) -> dict:
        """Opens a bill. The user approves `pay`, or you fund `deposit`."""
        return self.request('POST', '/v1/connect/bills', body=body)

    def get_bill(self, id: str) -> dict:
        """One bill, with its ways to pay while it is open."""
        return self.request('GET', f'/v1/connect/bills/{_seg(id)}')

    def list_bills(self, customer_ref: Optional[str] = None, before: Optional[str] = None) -> dict:
        """Your bills."""
        return self.request('GET', '/v1/connect/bills', query={'customerRef': customer_ref, 'before': before})

    def cancel_bill(self, id: str) -> dict:
        """Stops a bill nobody has paid."""
        return self.request('POST', f'/v1/connect/bills/{_seg(id)}/cancel')

    def create_schedule(self, body: dict) -> dict:
        """Proposes a payment that repeats. The user approves it once in the Klyro popup."""
        return self.request('POST', '/v1/connect/schedules', body=body)

    def get_schedule(self, id: str) -> dict:
        """One schedule and what it has paid."""
        return self.request('GET', f'/v1/connect/schedules/{_seg(id)}')

    def list_schedules(self, customer_ref: Optional[str] = None, before: Optional[str] = None) -> dict:
        """Your schedules."""
        return self.request('GET', '/v1/connect/schedules', query={'customerRef': customer_ref, 'before': before})

    def cancel_schedule(self, id: str) -> dict:
        """Stops a schedule: no more payments go out."""
        return self.request('POST', f'/v1/connect/schedules/{_seg(id)}/cancel')

    def account_balance(self, address: str) -> dict:
        """The balance of an account its owner shared with your app."""
        return self.request('GET', f'/v1/connect/accounts/{_seg(address)}/balance')

    def account_networks(self, address: str) -> dict:
        """Its address and balance on every network, if its owner agreed to show them all."""
        return self.request('GET', f'/v1/connect/accounts/{_seg(address)}/networks')

    def account_history(self, address: str, query: dict) -> dict:
        """Its payments, newest first: query `before`, `limit`."""
        return self.request('GET', f'/v1/connect/accounts/{_seg(address)}/history', query=query)

    def naira_rate(self) -> dict:
        """Naira per USDC now, Klyro's fee and the limits."""
        return self.request('GET', '/v1/connect/naira/rate')

    def naira_networks(self) -> dict:
        """Every network and coin a naira order can be delivered as."""
        return self.request('GET', '/v1/connect/naira/networks')

    def quote_naira_order(self, query: dict) -> dict:
        """What a naira order would deliver: `amountNgn`, `chain`, `address`, `asset`."""
        return self.request('GET', '/v1/connect/naira/quote', query=query)

    def verify_naira_customer(self, body: dict) -> dict:
        """Registers one of your users and checks their NIN, once."""
        return self.request('POST', '/v1/connect/naira/customers', body=body)

    def get_naira_customer(self, customer_ref: str) -> dict:
        """Whether a user is verified."""
        return self.request('GET', f'/v1/connect/naira/customers/{_seg(customer_ref)}')

    def create_naira_order(self, body: dict) -> dict:
        """Your user pays naira by bank transfer. `settle` says who gets the USDC: `chain` and `address`, or `to` set to `app` for your own account."""
        return self.request('POST', '/v1/connect/naira/orders', body=body)

    def get_naira_order(self, id: str) -> dict:
        """One naira order."""
        return self.request('GET', f'/v1/connect/naira/orders/{_seg(id)}')

    def list_naira_orders(self, customer_ref: Optional[str] = None, before: Optional[str] = None) -> dict:
        """Your naira orders."""
        return self.request('GET', '/v1/connect/naira/orders', query={'customerRef': customer_ref, 'before': before})

    def naira_banks(self) -> dict:
        """Banks Klyro can pay out to."""
        return self.request('GET', '/v1/connect/naira/banks')

    def verify_bank(self, body: dict) -> dict:
        """The name on a bank account. Show it to your user before paying out."""
        return self.request('POST', '/v1/connect/naira/verify-bank', body=body)

    def create_naira_payout(self, body: dict) -> dict:
        """Pays naira into a bank account: fund `deposit` with USDC, or with the coin in `from`."""
        return self.request('POST', '/v1/connect/naira/payouts', body=body)

    def naira_payout_networks(self) -> dict:
        """Every coin on every network a naira payout can be paid with."""
        return self.request('GET', '/v1/connect/naira/payouts/networks')

    def quote_naira_payout(self, body: dict) -> dict:
        """What cashing out the coin in `from` would pay into a bank."""
        return self.request('POST', '/v1/connect/naira/payouts/quote', body=body)

    def get_naira_payout(self, id: str) -> dict:
        """One naira payout."""
        return self.request('GET', f'/v1/connect/naira/payouts/{_seg(id)}')

    def cancel_naira_payout(self, id: str, body: dict) -> dict:
        """Calls off a payout opened with `from` whose coin was not sent. Send an empty body."""
        return self.request('POST', f'/v1/connect/naira/payouts/{_seg(id)}/cancel', body=body)

    def list_naira_payouts(self, customer_ref: Optional[str] = None, before: Optional[str] = None) -> dict:
        """Your naira payouts."""
        return self.request('GET', '/v1/connect/naira/payouts', query={'customerRef': customer_ref, 'before': before})

    def verify_message(self, body: dict) -> dict:
        """Checks a message signed with a Klyro account's passkey."""
        return self.request('POST', '/v1/connect/verify-message', body=body)

    def bridge_routes(self) -> dict:
        """Every pair of chains USDC can move between."""
        return self.request('GET', '/v1/bridge/routes')

    def quote_bridge(self, body: dict) -> dict:
        """What moving USDC between two chains costs, and what arrives."""
        return self.request('POST', '/v1/bridge/quote', body=body)

    def prepare_bridge_transfer(self, body: dict) -> dict:
        """Unsigned transactions for the sender's own wallet. Moves nothing."""
        return self.request('POST', '/v1/bridge/transfers', body=body)

    def bridge_status(self, chain: str, id: str) -> dict:
        """Where a transfer is: the chain it left and the hash of its burn, or its `follow` values."""
        return self.request('GET', f'/v1/bridge/transfers/{_seg(chain)}/{_seg(id)}')

    def claim_bridge_transfer(self, chain: str, id: str, body: dict) -> dict:
        """The unsigned last step of a transfer that is waiting to be claimed."""
        return self.request('POST', f'/v1/bridge/transfers/{_seg(chain)}/{_seg(id)}/claim', body=body)
    # END GENERATED


def verify_webhook(raw_body: Union[str, bytes], header: Optional[str], secret: str, tolerance_secs: int = 300) -> bool:
    """True when the X-Klyro-Signature header matches the raw body. Check it before you parse the body."""
    parts = dict(p.split('=', 1) for p in (header or '').split(',') if '=' in p)
    t = parts.get('t', '')
    if not (t.isascii() and t.isdigit()) or abs(time.time() - int(t)) > tolerance_secs:
        return False
    raw = raw_body.encode() if isinstance(raw_body, str) else raw_body
    want = hmac.new(secret.encode(), t.encode() + b'.' + raw, hashlib.sha256).hexdigest()
    return hmac.compare_digest(want.encode(), parts.get('v1', '').encode())
