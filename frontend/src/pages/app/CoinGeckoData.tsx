import { PageHead } from '../../components/ui'
import { CoinGeckoBody } from '../CoinGecko'

/** The same page as the public one, inside the app, so it is one tap from the menu. */
export default function CoinGeckoData() {
  return (
    <div data-no-motion>
      <PageHead title="CoinGecko data" />
      <CoinGeckoBody />
    </div>
  )
}
