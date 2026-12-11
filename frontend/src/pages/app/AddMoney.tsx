import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { DoneButton } from '../../components/DoneButton'
import { StellarGate } from '../../components/StellarGate'
import { useStarknetState } from '../../components/StarknetState'
import { Select } from '../../components/Select'
import { PageHead, Segmented } from '../../components/ui'
import { receiveCrypto, type ReceiveSource } from '../../lib/stellar'
import { BuyFlow } from './BuyNaira'
import { ReceiveFlow } from './CrossChain'
import { AskAmount, MoneyIn, StarknetReceive, StellarDeposit } from './ReceiveStellar'

type From = 'bank' | 'wallet' | 'friend'

/**
 * Receive: one place for every way money comes in. People pick where the money comes from, never a route:
 * a bank (naira), another wallet or exchange (any network), or a friend. It all lands as dollars (USDC).
 */
export default function AddMoney() {
  const [params, setParams] = useSearchParams()
  const from: From = params.get('from') === 'wallet' ? 'wallet' : params.get('from') === 'friend' ? 'friend' : 'bank'
  const setFrom = (f: From) => setParams({ from: f }, { replace: true })
  return (
    <>
      <PageHead title="Receive">Pick where it's coming from. Whatever you send arrives in your account as dollars.</PageHead>
      <StellarGate>
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-4">
            <Segmented<From>
              value={from}
              onChange={setFrom}
              options={[
                { value: 'bank', label: 'From a bank' },
                { value: 'wallet', label: 'From a wallet' },
                { value: 'friend', label: 'From a friend' },
              ]}
            />
            {from === 'bank' ? <BuyFlow /> : from === 'wallet' ? <FromWallet /> : <AskAmount />}
          </div>
          <div className="min-w-0">
            <MoneyIn />
          </div>
        </div>
        {/* The bank route shows its own Done once the account number is up. */}
        {from !== 'bank' && <DoneButton />}
      </StellarGate>
    </>
  )
}

/**
 * Another wallet or an exchange: say where it's sending from. Stellar and Starknet pay this account
 * directly; anything else gets a one-time address that converts it to dollars on the way in.
 */
function FromWallet() {
  const sn = useStarknetState().state
  const [sources, setSources] = useState<ReceiveSource[]>([])
  const [pick, setPick] = useState('stellar')
  useEffect(() => {
    receiveCrypto.options().then((o) => setSources(o.available ? o.sources : []), () => {})
  }, [])
  const options = [
    { value: 'stellar', label: 'Stellar (XLM or USDC)' },
    ...(sn ? [{ value: 'starknet', label: 'Starknet (USDC, STRK or ETH)' }] : []),
    ...sources.map((s) => ({ value: s.assetId, label: `${s.symbol} on ${s.chainName}` })),
  ]
  return (
    <div className="space-y-4">
      <Select label="Sending from" value={pick} onChange={setPick} options={options} />
      {pick === 'stellar' ? <StellarDeposit /> : pick === 'starknet' && sn ? <StarknetReceive address={sn.address} /> : <ReceiveFlow key={pick} source={pick} />}
    </div>
  )
}
