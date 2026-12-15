import { Link, isRouteErrorResponse, useRouteError } from 'react-router-dom'
import { useEffect } from 'react'
import { RotateCcw } from 'lucide-react'
import { report } from '../lib/report'
import { Mark } from './Logo'

export function NotFound() {
  return (
    <div className="grid min-h-dvh place-items-center px-5 text-center">
      <div className="flex flex-col items-center">
        <Mark className="size-10" />
        <h1 className="mt-6 font-display text-3xl font-semibold tracking-tight">This page doesn’t exist</h1>
        <p className="mt-2 text-dim">The link may be old or mistyped.</p>
        <Link to="/" className="mt-6 inline-flex h-11 items-center rounded-full bg-acid px-5 text-sm font-medium text-on-acid">
          Go to the home page
        </Link>
      </div>
    </div>
  )
}

/** Shown when a page throws, instead of React Router's developer screen. */
export function RouteError() {
  const err = useRouteError()
  const msg = isRouteErrorResponse(err) ? `${err.status} ${err.statusText}` : err instanceof Error ? err.message : String(err)
  // React Router catches what a page throws, so the window listeners never see it.
  useEffect(() => {
    if (import.meta.env.DEV) console.error(err)
    if (!isRouteErrorResponse(err)) report(err)
  }, [err])
  return (
    <div className="grid min-h-dvh place-items-center px-5">
      <div className="flex w-full max-w-md min-w-0 flex-col items-center text-center">
        <Mark className="size-10" />
        <h1 className="mt-6 font-display text-2xl font-semibold tracking-tight sm:text-3xl">This page hit an error</h1>
        <p className="mt-2 text-dim">Your wallet and keys are safe. Reload the page, or go back to the overview.</p>
        <code className="mt-5 block w-full max-w-full truncate rounded-xl bg-raise px-3 py-2 font-mono text-xs text-dim">{msg}</code>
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
