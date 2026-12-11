import { useNavigate } from 'react-router-dom'
import { Check } from 'lucide-react'
import { Button } from './ui'

/** Screens that leave you waiting (an address to share, a code to show) end with one clear way back home. */
export function DoneButton({ to = '/app' }: { to?: string }) {
  const nav = useNavigate()
  return (
    <div className="mt-6 flex justify-center">
      <Button variant="primary" className="h-12 w-full text-base sm:w-72" onClick={() => nav(to)}>
        <Check className="size-4" /> Done
      </Button>
    </div>
  )
}
