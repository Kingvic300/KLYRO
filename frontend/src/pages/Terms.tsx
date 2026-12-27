/** Terms page. The words are in lib/terms.ts; the companies behind each service are listed here. */
import { LegalPage } from '../components/LegalPage'
import { TERMS } from '../lib/terms'

/** Who does what behind Klyro's screens: the app stays plain, the providers are named here. */
const PROVIDERS: { what: string; who: string; detail: string }[] = [
  { what: 'Buying with naira, cash-out to a bank, bills', who: 'Linq (Linq for Business)', detail: 'Receives your bank transfer, converts naira to USDC, pays naira out to banks and checks your NIN. Linq sets its own exchange rate and charges its own fee, both included in the amount shown before you pay.' },
  { what: 'Sending to other chains, and tokens bought on other chains', who: 'NEAR Intents (1Click)', detail: 'A cross-chain swap network. It receives USDC or XLM from Klyro on Stellar and delivers the token you chose on the other chain. If it cannot deliver, it refunds to your Klyro account on Stellar.' },
  { what: 'Native USDC to other chains', who: 'Circle (CCTP)', detail: 'Burns USDC on Stellar and mints the same amount of native USDC on the chain you send to.' },
  { what: 'Swaps on Stellar', who: 'Soroswap', detail: 'The pools that trade XLM and USDC on Stellar when you swap or top up.' },
  { what: 'Swaps on Base, Monad and other EVM networks', who: 'KyberSwap', detail: 'Finds the price when USDC from your Klyro balance becomes a network’s own coin.' },
  { what: 'Swaps on Injective', who: 'LI.FI', detail: 'Finds the exchange that swaps USDC and INJ on Injective. Its own fee, about 0.25%, is already in the price shown.' },
  { what: 'Swaps on Starknet', who: 'AVNU', detail: 'Finds the price for STRK and ETH swaps on Starknet.' },
  { what: 'Prices', who: 'CoinGecko', detail: 'Market prices used to show your balance in naira and dollars. They are estimates; the price you get is the one shown when you confirm.' },
  { what: 'Networks', who: 'Stellar, Sui, Starknet and other blockchains', detail: 'Your money is held in accounts on these public networks, controlled by your passkey. Klyro fronts the network fee and takes it back from the payment, or the app pays it, so you need no gas token.' },
]

export default function Terms() {
  return (
    <LegalPage
      doc={TERMS}
      other={{ label: 'privacy policy', href: '/privacy' }}
      providers={
        <ul className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {PROVIDERS.map((p) => (
            <li key={p.who} className="rounded-2xl border border-line bg-panel p-5">
              <p className="font-medium">{p.who}</p>
              <p className="mt-0.5 text-sm text-dim">{p.what}</p>
              <p className="mt-3 text-sm leading-relaxed text-dim">{p.detail}</p>
            </li>
          ))}
        </ul>
      }
    />
  )
}
