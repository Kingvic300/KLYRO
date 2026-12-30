/** Says on a money screen that a service it needs is not answering, before anyone starts. Shows nothing otherwise. */
import { Link } from 'react-router-dom'
import { TriangleAlert } from 'lucide-react'
import { useStatus, type ServiceId } from '../lib/status'

export function ServiceNotice({ needs }: { needs: ServiceId[] }) {
  const { status } = useStatus()
  const down = status?.services.filter((s) => s.state === 'down' && needs.includes(s.id)) ?? []
  if (!down.length) return null
  return (
    <div role="status" className="mb-4 flex gap-3 rounded-2xl bg-warn/10 p-4 text-sm leading-relaxed text-warn">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
      <p>
        {down.map((s) => s.name).join(' and ')} {down.length === 1 && down[0].id === 'stellar' ? 'is' : 'are'} not working properly right now. Wait before starting something new. If you already sent money, don't send it again: Klyro keeps checking it.{' '}
        <Link to="/status" className="font-medium underline underline-offset-4">See status</Link>
      </p>
    </div>
  )
}
