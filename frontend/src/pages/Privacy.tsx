/** Privacy policy page. The words are in lib/privacy.ts. */
import { LegalPage } from '../components/LegalPage'
import { PRIVACY } from '../lib/privacy'

export default function Privacy() {
  return <LegalPage doc={PRIVACY} other={{ label: 'terms and conditions', href: '/terms' }} />
}
