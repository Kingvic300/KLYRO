/** Klyro Wrapped: your year in dollars. Money in and out, who you paid most, your busiest month, and what the naira did. */
import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { FileDown, MessageCircle, Play, Sparkles } from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import { useSearchParams } from 'react-router-dom'
import { WrappedStory } from '../../components/WrappedStory'
import { sound } from '../../lib/wrappedSound'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Bars } from '../../components/Charts'
import { Button, PageHead, Panel, Segmented, SkeletonLines, rise } from '../../components/ui'
import { market, short, stellar, type Wrapped as W } from '../../lib/stellar'
import { nameFor } from '../../lib/payees'
import { fmtNgn } from '../../lib/worth'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const who = (a: string) => nameFor(a) ?? short(a)

export default function Wrapped() {
  return (
    <>
      <PageHead title="Your year in dollars">What went in and out of your Klyro account, who you paid most, and what the naira did. Only you can see this.</PageHead>
      <StellarGate>
        <Inner />
      </StellarGate>
    </>
  )
}

function Inner() {
  const now = new Date().getUTCFullYear()
  const [year, setYear] = useState(now)
  const w = usePrivate((a) => stellar.wrapped(a, year), [year])
  const years = Array.from({ length: now - 2025 + 1 }, (_, i) => now - i)
  if (w.needsSignIn) return <SignInPrompt onSignIn={w.signIn} what="your year" />
  return (
    <div className="space-y-5">
      {years.length > 1 && <Segmented value={year} onChange={setYear} options={years.map((y) => ({ value: y, label: String(y) }))} />}
      {!w.data || w.data.year !== year ? <SkeletonLines lines={6} className="card p-5" /> : <Story w={w.data} />}
    </div>
  )
}

/** The naira price of a dollar at the start of the year (or the earliest day known) and now. */
function useNairaYear(year: number) {
  const [r, setR] = useState<{ start: number; end: number; from: number } | null>(null)
  useEffect(() => {
    market.ngnHistory(365).then(
      (h) => {
        const pts = h.prices.filter(([t]) => new Date(t).getUTCFullYear() === year)
        if (pts.length < 2) return setR(null)
        setR({ start: pts[0][1], end: pts[pts.length - 1][1], from: pts[0][0] })
      },
      () => setR(null),
    )
  }, [year])
  return r
}

function Story({ w }: { w: W }) {
  const naira = useNairaYear(w.year)
  // ?play=1 (the December banner on Home) opens the story straight away.
  const [params, setParams] = useSearchParams()
  const [playing, setPlaying] = useState(() => params.get('play') === '1')
  const stopPlaying = () => {
    setPlaying(false)
    if (params.has('play')) setParams((p) => (p.delete('play'), p), { replace: true })
  }
  const empty = !w.sentCount && !w.receivedCount && !w.swaps
  if (empty)
    return (
      <Panel>
        <p className="p-6 text-sm text-dim">Nothing moved through your Klyro account in {w.year} yet. Your year shows here once money comes in or goes out.</p>
      </Panel>
    )
  const top = w.topRecipients[0]
  const change = naira ? ((naira.end - naira.start) / naira.start) * 100 : 0
  const share = [
    `My ${w.year} on Klyro:`,
    `${w.receivedCount} payments in, ${w.sentCount} out.`,
    w.people ? `Paid ${w.people} ${w.people === 1 ? 'person' : 'people'}.` : '',
    w.busiestMonth ? `Busiest month: ${LONG[w.busiestMonth.month]}.` : '',
    'https://klyro.usestakesync.xyz',
  ]
    .filter(Boolean)
    .join(' ')
  const cards = [
    { k: 'Money in', v: usd(w.receivedUsd), note: `${w.receivedCount} payment${w.receivedCount === 1 ? '' : 's'}` },
    { k: 'Money out', v: usd(w.sentUsd), note: `${w.sentCount} payment${w.sentCount === 1 ? '' : 's'}` },
    { k: 'People paid', v: String(w.people), note: top ? `Most: ${who(top.address)}, ${usd(top.usd)} over ${top.count}` : 'No one yet' },
    { k: 'Busiest month', v: w.busiestMonth ? LONG[w.busiestMonth.month] : '—', note: w.busiestMonth ? `${w.busiestMonth.count} payments and swaps` : '' },
    { k: 'Biggest payment', v: w.biggest ? usd(w.biggest.usd) : '—', note: w.biggest ? `${Number(w.biggest.amount).toLocaleString()} ${w.biggest.asset} on ${new Date(w.biggest.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : '' },
    { k: 'Swaps', v: String(w.swaps), note: w.firstAt ? `First money moved on ${new Date(w.firstAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}` : '' },
  ]
  const pdf = () => {
    document.body.classList.add('printing-doc')
    const done = () => (document.body.classList.remove('printing-doc'), window.removeEventListener('afterprint', done))
    window.addEventListener('afterprint', done)
    window.print()
  }
  return (
    <motion.div initial="hidden" animate="show" className="print-doc grid gap-5 lg:grid-cols-3">
      <AnimatePresence>{playing && <WrappedStory w={w} naira={naira} onClose={stopPlaying} />}</AnimatePresence>
      <button onClick={() => (sound.unlock(), setPlaying(true))} className="no-print group relative flex items-center gap-4 overflow-hidden rounded-[24px] bg-acid p-5 text-left text-on-acid lg:col-span-3">
        <span aria-hidden className="absolute -top-14 -right-8 size-44 rounded-full bg-black/10" />
        <span className="relative grid size-12 place-items-center rounded-full bg-black text-white transition-transform group-hover:scale-105">
          <Play className="size-5 fill-current" />
        </span>
        <span className="relative">
          <span className="block font-display text-xl font-bold">Play your {w.year} Wrapped</span>
          <span className="block text-sm opacity-80">Your year in money, one slide at a time.</span>
        </span>
      </button>
      <div className="hidden lg:col-span-3 print:block">
        <p className="font-display text-2xl font-semibold">Klyro year summary, {w.year}</p>
        <p className="text-sm">Generated {new Date().toLocaleDateString(undefined, { dateStyle: 'long' })}. For your records and tax return; check figures against your statements.</p>
      </div>
      {cards.map((c) => (
        <motion.div key={c.k} variants={rise} className="card p-5">
          <p className="micro text-dim">{c.k}</p>
          <p className="mt-2 truncate font-display text-3xl font-semibold tracking-tight tabular-nums">{c.v}</p>
          {c.note && <p className="mt-1 text-sm text-dim">{c.note}</p>}
        </motion.div>
      ))}
      <Panel className="lg:col-span-2" label="Month by month">
        <div className="p-5">
          <Bars label={`Money in and out each month of ${w.year}`} bars={w.months.map((m, i) => ({ label: MONTHS[i], v: m.inUsd + m.outUsd, note: `In ${usd(m.inUsd)}, out ${usd(m.outUsd)}` }))} />
        </div>
      </Panel>
      <Panel label="The naira this year" aside={<Sparkles className="size-3.5 text-dim" />}>
        <div className="p-5 text-sm">
          {naira ? (
            <>
              <p className="font-display text-2xl font-semibold tabular-nums">
                {fmtNgn(naira.start)} → {fmtNgn(naira.end)}
              </p>
              <p className="mt-1 text-dim">
                The market price of $1 {change >= 0 ? 'rose' : 'fell'} {Math.abs(change).toFixed(1)}% since {new Date(naira.from).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}. $100 held all that time was worth {fmtNgn(naira.start * 100)} then and {fmtNgn(naira.end * 100)} now.
              </p>
            </>
          ) : (
            <p className="text-dim">The naira rate for {w.year} isn't available right now.</p>
          )}
        </div>
      </Panel>
      <div className="lg:col-span-3">
        <p className="text-xs text-dim">USDC counts as $1. XLM is valued at today's price ({usd(w.xlmUsd)}). Swaps change the form of your money, so they are not counted as money in or out. Bills and cash-outs count as money out.</p>
        <Button className="no-print mt-4 mr-2" onClick={pdf}>
          <FileDown className="size-4" /> Save year summary as PDF
        </Button>
        <a href={`https://wa.me/?text=${encodeURIComponent(share)}`} target="_blank" rel="noreferrer" className="no-print mt-4 inline-block">
          <Button variant="primary">
            <MessageCircle className="size-4" /> Share on WhatsApp
          </Button>
        </a>
        <p className="no-print mt-2 text-xs text-dim">The shared message says how many payments you made and your busiest month. It never includes amounts or who you paid.</p>
      </div>
    </motion.div>
  )
}
