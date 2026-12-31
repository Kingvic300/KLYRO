/** Builds what the server returns from /v1/stellar/prepare, as the network's own library does. For the preview and the tests. */
import { Address, Asset, authorizeEntry, nativeToScVal, Networks, StrKey, xdr } from '@stellar/stellar-sdk'

export const ACCOUNT = StrKey.encodeContract(new Uint8Array(32).fill(7) as never)
export const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
export const VALID_UNTIL = 123_456
const pass = Networks.TESTNET
const contract = (a: string) => (a === 'XLM' ? Asset.native() : new Asset('USDC', USDC_ISSUER)).contractId(pass)
const addr = (a: string) => new Address(a).toScVal()
const i128 = (v: string) => {
  const [w, f = ''] = v.split('.')
  return nativeToScVal(BigInt(w! + f.padEnd(7, '0')), { type: 'i128' })
}
export interface Move {
  asset: string
  to: string
  amount: string
}
const pay = (m: Move) => ({ contract: contract(m.asset), fn: 'transfer', args: [addr(ACCOUNT), addr(m.to), i128(m.amount)] })
const call = (c: { contract: string; fn: string; args: xdr.ScVal[] }) =>
  xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('args'), val: xdr.ScVal.scvVec(c.args) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('contract'), val: addr(c.contract) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('func'), val: xdr.ScVal.scvSymbol(c.fn) }),
  ])

/** One payment, with a fee beside it when there is one; or a plain call on the account, such as `lock`. */
export async function build(o: { move?: Move; fee?: Move; self?: string }) {
  const b = o.self ? { contract: ACCOUNT, fn: o.self, args: [] as xdr.ScVal[] } : o.fee ? { contract: ACCOUNT, fn: 'execute', args: [xdr.ScVal.scvVec([call(pay(o.fee)), call(pay(o.move!))])] } : pay(o.move!)
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({ address: new Address(ACCOUNT).toScAddress(), nonce: 42n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(b.contract).toScAddress(), functionName: b.fn, args: b.args })),
      subInvocations: [],
    }),
  })
  let payload: Uint8Array = new Uint8Array()
  await authorizeEntry(entry, async (_p, h) => ((payload = h), { signatureScVal: xdr.ScVal.scvVoid() }), VALID_UNTIL, pass)
  return { entry: entry.toXDR('base64'), payload: btoa(String.fromCharCode(...payload)), validUntil: VALID_UNTIL }
}
