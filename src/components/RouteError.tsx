import { Link, isRouteErrorResponse, useRouteError } from 'react-router-dom'
import { RotateCcw } from 'lucide-react'
import { Mark } from './Logo'

/** Shown when a page throws, instead of React Router's developer screen. */
export function RouteError() {
  const err = useRouteError()
  const msg = isRouteErrorResponse(err) ? `${err.status} ${err.statusText}` : err instanceof Error ? err.message : String(err)
  if (import.meta.env.DEV) console.error(err)
  return (
    <div className="grid min-h-dvh place-items-center px-5">
      <div className="flex max-w-md flex-col items-center text-center">
        <Mark className="size-10" />
        <h1 className="mt-6 font-display text-3xl font-semibold tracking-tight">This page hit an error</h1>
        <p className="mt-2 text-dim">Your wallet and keys are safe. Reload the page, or go back to the overview.</p>
        <code className="mt-5 max-w-full truncate rounded-xl bg-raise px-3 py-2 font-mono text-xs text-dim">{msg}</code>
        <div className="mt-6 flex gap-2">
          <button onClick={() => location.reload()} className="inline-flex h-10 items-center gap-2 rounded-full bg-acid px-5 text-sm font-medium text-on-acid">
            <RotateCcw className="size-4" /> Reload
          </button>
          <Link to="/app" className="inline-flex h-10 items-center rounded-full border border-line-strong px-5 text-sm font-medium">
            Overview
          </Link>
        </div>
      </div>
    </div>
  )
}
