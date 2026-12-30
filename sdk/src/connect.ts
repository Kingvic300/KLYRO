/**
 * Klyro Connect for the browser: let people use their Klyro account inside your app.
 *
 *   const klyro = new KlyroConnect({ appId: 'app_…' })
 *   const { address } = await klyro.connect()
 *   const { hash } = await klyro.pay(requestId)            // a request made with your API key
 *   const signed = await klyro.signMessage('Log in to Chess Arena')
 *   await klyro.requestSession({ sessionKey: 'G…', asset: 'USDC', limit: '10', hours: 24 })
 *
 * Each call opens the Klyro popup. The user confirms with their passkey there; your page never
 * sees a key. The popup only answers the origins registered for your app in the dashboard.
 */
export interface ConnectOptions {
  appId: string
  /** The Klyro web app. */
  url?: string
  /** Popup size. */
  width?: number
  height?: number
}

export interface SignedMessage {
  address: string
  message: string
  publicKey: string
  assertion: { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string }
}

/** A cash-out that started: `naira` to the bank, `usdc` sent from the wallet (Klyro's fee included). */
export interface CashOutResult {
  status: 'submitted'
  orderId: string
  naira: string
  usdc: string
  txHash: string
}

export class KlyroConnectError extends Error {
  readonly code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

type Action =
  | { action: 'connect' }
  | { action: 'pay'; requestId: string }
  | { action: 'sign'; message: string }
  | { action: 'session'; sessionKey: string; asset: 'XLM' | 'USDC'; limit: string; hours: number; recipient?: string; label?: string }
  | { action: 'cashout'; amount?: string; asset?: 'USDC' }
  | { action: 'schedule'; scheduleId: string }
  | { action: 'share'; networks?: boolean }

export class KlyroConnect {
  private readonly appId: string
  private readonly url: string
  private readonly size: { width: number; height: number }

  constructor(o: ConnectOptions) {
    if (!/^app_[A-Za-z0-9_-]+$/.test(o.appId)) throw new KlyroConnectError('appId looks wrong; copy it from the Klyro developer dashboard.', 'bad_app')
    this.appId = o.appId
    this.url = (o.url ?? 'https://klyro.usestakesync.xyz').replace(/\/$/, '')
    this.size = { width: o.width ?? 440, height: o.height ?? 680 }
  }

  connect() {
    return this.open<{ address: string; network: string }>({ action: 'connect' })
  }
  /**
   * Pays a payment request. `hash` is the transaction; `requestId` comes back so you can match it even
   * if your page lost it. Pass a promise to open the popup at once (inside the click, so it isn't
   * blocked) while your server creates the request: `klyro.pay(createRequestOnServer())`.
   */
  pay(requestId: string | Promise<string>) {
    return this.open<{ hash: string; address: string; requestId: string }>(Promise.resolve(requestId).then((id) => ({ action: 'pay' as const, requestId: id })))
  }
  signMessage(message: string) {
    return this.open<SignedMessage>({ action: 'sign', message })
  }
  /**
   * Opens the user's own Klyro cash-out screen (bank, amount, passkey). `amount` (USDC) pre-fills the
   * naira for about that much, Klyro's fee included; the user can change it. Resolves once the
   * cash-out has started (the USDC is sent), while Klyro still shows its success screen; the user
   * follows it in Klyro, and cashout.<status> webhooks report the payout. Rejects with a
   * KlyroConnectError whose code is `cancelled` (closed or cancelled before paying), `declined` (the
   * passkey prompt was declined), `payout_refunded` / `payout_failed` (paid, but the cash-out could
   * not start: Klyro refunded the USDC), `bank_lookup_failed`, or the server's own code.
   */
  cashOut(o: { amount?: string; asset?: 'USDC' } = {}) {
    return this.open<CashOutResult>({ action: 'cashout', ...o })
  }
  /**
   * Shows the user a schedule your server proposed (`createSchedule`). Once they approve, Klyro sends each payment on time.
   * Takes a promise, like `pay`, so the popup opens inside the click.
   */
  approveSchedule(scheduleId: string | Promise<string>) {
    return this.open<{ address: string; scheduleId: string }>(Promise.resolve(scheduleId).then((id) => ({ action: 'schedule' as const, scheduleId: id })))
  }
  /**
   * Asks to see their balance and payments on Stellar. Once they agree, your server can call `accountBalance` and `accountHistory`.
   * With `networks: true` it also asks for their address and balance on every network: then `accountNetworks` answers too.
   */
  shareAccount(o: { networks?: boolean } = {}) {
    return this.open<{ address: string }>({ action: 'share', ...(o.networks ? { networks: true } : {}) })
  }
  requestSession(s: { sessionKey: string; asset: 'XLM' | 'USDC'; limit: string; hours: number; recipient?: string; label?: string }) {
    return this.open<{ address: string; expiresAt: number }>({ action: 'session', ...s })
  }

  /** Opens the popup now; sends the request once both the popup is ready and `req` has resolved. */
  private open<T>(req: Action | Promise<Action>): Promise<T> {
    const left = Math.max(0, (window.screen.width - this.size.width) / 2)
    const top = Math.max(0, (window.screen.height - this.size.height) / 2)
    const popup = window.open(`${this.url}/connect?app=${encodeURIComponent(this.appId)}`, 'klyro-connect', `popup,width=${this.size.width},height=${this.size.height},left=${left},top=${top}`)
    if (!popup) return Promise.reject(new KlyroConnectError('The browser blocked the Klyro popup. Call this from a click handler.', 'popup_blocked'))
    const origin = new URL(this.url).origin
    return new Promise<T>((resolve, reject) => {
      const done = (fn: () => void) => {
        window.removeEventListener('message', onMessage)
        clearInterval(watch)
        fn()
      }
      const onMessage = (e: MessageEvent) => {
        if (e.origin !== origin || e.source !== popup) return
        const d = e.data as { type?: string; result?: T; error?: { message: string; code: string } }
        if (d?.type === 'klyro:ready')
          Promise.resolve(req).then(
            (r) => popup.postMessage({ type: 'klyro:request', ...r }, origin),
            (err: Error) => done(() => (popup.close(), reject(new KlyroConnectError(err?.message ?? 'The request could not be created.', 'request_failed')))),
          )
        else if (d?.type === 'klyro:result') done(() => (d.error ? reject(new KlyroConnectError(d.error.message, d.error.code)) : resolve(d.result as T)))
      }
      const watch = setInterval(() => popup.closed && done(() => reject(new KlyroConnectError('The user closed the Klyro window.', 'cancelled'))), 500)
      window.addEventListener('message', onMessage)
    })
  }
}
