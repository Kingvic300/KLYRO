import { Download } from 'lucide-react'
import { Footer, SiteNav } from './Landing'
import { Mark } from '../components/Logo'
import { CopyText } from '../components/ui'

const MARKS = [
  { name: 'Mark, for light backgrounds', file: 'logo', bg: 'bg-white', text: 'text-[#101018]' },
  { name: 'Mark, for dark backgrounds', file: 'logo-dark', bg: 'bg-[#0e0e12]', text: 'text-[#f5f6f8]' },
  { name: 'App icon', file: 'logo-icon', bg: 'bg-[#f6f7f9]', text: 'text-[#101018]' },
]
const COLORS = [
  { name: 'Klyro yellow', hex: '#FFD23F', use: 'The eye, buttons, the app icon' },
  { name: 'Ink', hex: '#101018', use: 'The mark and text on light backgrounds' },
  { name: 'Paper', hex: '#F5F6F8', use: 'The mark and text on dark backgrounds' },
  { name: 'Pupil', hex: '#111114', use: 'Text on Klyro yellow' },
]
const BUTTON = `<button style="display:inline-flex;align-items:center;gap:8px;height:44px;padding:0 20px;border:0;border-radius:999px;background:#FFD23F;color:#111114;font:600 15px/1 system-ui,sans-serif;cursor:pointer">
  <img src="https://klyro.usestakesync.xyz/logo/logo.svg" alt="" width="22" height="22"> Pay with Klyro
</button>`

/** Logos, colors and a ready "Pay with Klyro" button for partners. */
export default function Brand() {
  return (
    <div className="relative">
      <SiteNav />
      <main className="w-full px-5 pt-10 pb-24 sm:px-8 2xl:px-16">
        <h1 className="font-display text-4xl font-bold tracking-[-0.03em] sm:text-5xl">Brand kit</h1>
        <p className="mt-4 max-w-2xl text-dim">For apps that use Klyro: the official mark, colors and a "Pay with Klyro" button. Use them as they are, so people recognise Klyro wherever they meet it.</p>

        <h2 className="mt-12 font-display text-2xl font-semibold">The mark</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          {MARKS.map((m) => (
            <div key={m.file} className="card overflow-hidden">
              <div className={`grid h-40 place-items-center lg:h-56 ${m.bg}`}>
                <img src={`/logo/${m.file}.svg`} alt={m.name} className="size-20" />
              </div>
              <div className="space-y-2 p-4">
                <p className="text-sm font-medium">{m.name}</p>
                <div className="flex flex-wrap gap-2 text-xs">
                  {[['SVG', `${m.file}.svg`], ['PNG 512', `${m.file}-512.png`], ['PNG 1024', `${m.file}-1024.png`]].map(([label, f]) => (
                    <a key={f} href={`/logo/${f}`} download className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-dim hover:text-fg">
                      <Download className="size-3" /> {label}
                    </a>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
        <p className="mt-4 text-sm text-dim">
          The wordmark is <span className="font-display font-bold tracking-[-0.04em] text-fg">klyro</span>, always lowercase, set in Space Grotesk Bold with tight tracking (−0.04em), to the right of the mark.
        </p>

        <h2 className="mt-12 font-display text-2xl font-semibold">Colors</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {COLORS.map((c) => (
            <div key={c.hex} className="card flex items-center gap-4 p-4">
              <span className="size-12 shrink-0 rounded-xl border border-line" style={{ background: c.hex }} />
              <div className="min-w-0">
                <p className="text-sm font-medium">{c.name}</p>
                <CopyText value={c.hex} className="font-mono text-xs" />
                <p className="text-xs text-dim">{c.use}</p>
              </div>
            </div>
          ))}
        </div>

        <h2 className="mt-12 font-display text-2xl font-semibold">"Pay with Klyro" button</h2>
        <div className="mt-4 card space-y-4 p-5">
          <div className="flex items-center gap-4">
            <button className="inline-flex h-11 items-center gap-2 rounded-full bg-[#FFD23F] px-5 text-[15px] font-semibold text-[#111114]">
              <Mark className="size-[22px]" blink={false} /> Pay with Klyro
            </button>
            <span className="text-sm text-dim">Open the Klyro popup from its click handler.</span>
          </div>
          <CopyText value={BUTTON} display="Copy the HTML" className="text-xs" />
        </div>

        <h2 className="mt-12 font-display text-2xl font-semibold">Please</h2>
        <ul className="mt-4 space-y-2 text-sm text-dim">
          <li>Keep clear space around the mark of at least half its width, and don't show it smaller than 16 px.</li>
          <li>Don't redraw, recolor, stretch, rotate or outline it, or put it on a busy photo.</li>
          <li>Say "Klyro" (one word, capital K) in text, and don't suggest Klyro endorses your app beyond using Klyro Connect.</li>
          <li>Only show Klyro's mark next to features that really use Klyro.</li>
        </ul>
      </main>
      <Footer />
    </div>
  )
}
