/** What Admin files as a fault: a real 5xx with its reason, and not a deliberate "not available". */
import { expect, it } from 'vitest'
import { fingerprint, parse } from '../../src/data/log-sink'

const line = (refused?: object) => parse(JSON.stringify({ level: 30, msg: 'request', method: 'GET', path: '/v1/cross-chain/fee', status: 503, ms: 9, refused }))!

it('a shut route is a warning, an outage is an error, and both say why', () => {
  expect(line({ reason: 'Arbitrum is not switched on yet', final: true })).toMatchObject({ level: 'warn', message: 'GET /v1/cross-chain/fee 503: Arbitrum is not switched on yet' })
  const down = line({ reason: 'Base is not answering', final: false })
  expect(down).toMatchObject({ level: 'error', message: 'GET /v1/cross-chain/fee 503: Base is not answering' })
  expect(line()).toMatchObject({ level: 'error', message: 'GET /v1/cross-chain/fee 503' })
  expect(fingerprint(down)).not.toBe(fingerprint(line({ reason: 'Polygon is not answering', final: false })))
})
