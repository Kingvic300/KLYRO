import { Component, type ReactNode } from 'react'
import { notLoaded } from '../lib/notLoaded'
import { onRefresh } from '../lib/refresh'

/**
 * Catches a page that crashes, so the menu and the other pages keep working. The page offers a retry,
 * and moving to another page clears it (the caller keys this by route).
 */
export class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  retry = () => (notLoaded(this.state.error) ? location.reload() : this.setState({ error: null }))
  off = () => {}
  componentDidMount() {
    this.off = onRefresh(async () => (this.state.error && this.retry(), true))
  }
  componentWillUnmount() {
    this.off()
  }
  componentDidCatch(error: Error) {
    console.error('Admin page crashed:', error)
  }
  render() {
    if (!this.state.error) return this.props.children
    const missing = notLoaded(this.state.error)
    return (
      <div role="alert" className="card mx-auto mt-10 max-w-lg p-6 text-center">
        <h2 className="font-display text-lg font-semibold">{missing ? 'This page did not load' : 'This page hit a problem'}</h2>
        <p className="mt-2 text-sm text-dim [overflow-wrap:anywhere]">{missing ? 'The connection may have dropped. Reload to get it again.' : this.state.error.message || 'Something unexpected went wrong.'} The rest of the console still works.</p>
        <button onClick={this.retry} className="mt-4 inline-flex h-10 items-center rounded-full bg-acid px-5 text-sm font-semibold text-on-acid hover:bg-acid-hi">
          {missing ? 'Reload' : 'Try again'}
        </button>
      </div>
    )
  }
}
