/** The Gno wallet's own page. Loaded only when opened: the Gno chain client is large. */
import { lazy, Suspense } from 'react'
import { PageHead, SkeletonPanel } from '../../components/ui'

const View = lazy(() => import('./Gno').then((m) => ({ default: m.GnoWalletView })))

export default function GnoPage() {
  return (
    <>
      <PageHead title="Gno wallet">GNOT on Gno.land: send it, buy or sell it, and see what moved.</PageHead>
      <Suspense fallback={<SkeletonPanel />}>
        <View />
      </Suspense>
    </>
  )
}
