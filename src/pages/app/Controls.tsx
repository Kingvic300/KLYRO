import { useState } from 'react'
import { Fuel, SlidersHorizontal } from 'lucide-react'
import { approve } from '../../components/Approval'
import { Button, Field, PageHead, Panel, Toggle } from '../../components/ui'
import { policyPlan, sponsorPlan } from '../../lib/plan'
import { fmtSol } from '../../lib/solana'
import { resetDevice, useStore } from '../../lib/store'

export default function Controls() {
  const policy = useStore((s) => s.policy)
  const sponsor = useStore((s) => s.sponsor)
  const activity = useStore((s) => s.activity)
  const [perTx, setPerTx] = useState(String(policy.perTxLimit))
  const [daily, setDaily] = useState(String(policy.dailyLimit))
  const [unknown, setUnknown] = useState(policy.allowUnknownRecipients)

  const next = { perTxLimit: Number(perTx) || 0, dailyLimit: Number(daily) || 0, allowUnknownRecipients: unknown }
  const dirty = next.perTxLimit !== policy.perTxLimit || next.dailyLimit !== policy.dailyLimit || unknown !== policy.allowUnknownRecipients
  const sponsoredToday = sponsor.enabled ? activity.filter((a) => a.status !== 'failed' && Date.now() - a.at < 86_400_000 && a.kind !== 'create' && a.kind !== 'airdrop').length : 0

  return (
    <>
      <PageHead code="// controls" title="Policies and fees">
        Rules enforced by the smart account program on every transaction, whoever signs it.
      </PageHead>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel label="Spending policy" aside={<SlidersHorizontal className="size-3.5 text-dim" />}>
          <div className="space-y-5 p-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Per transfer" inputMode="decimal" value={perTx} onChange={(e) => setPerTx(e.target.value.replace(/[^\d.]/g, ''))} suffix="USDC" />
              <Field label="Per 24 hours" inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value.replace(/[^\d.]/g, ''))} suffix="USDC" />
            </div>
            <div className="flex items-start justify-between gap-4 border-t border-line pt-5">
              <div>
                <p className="text-sm">Allow new recipients</p>
                <p className="mt-1 text-xs text-dim">When off, transfers only go to guardians and addresses you have paid before.</p>
              </div>
              <Toggle on={unknown} onChange={setUnknown} label="Allow new recipients" />
            </div>
            <Button variant="primary" className="w-full" disabled={!dirty} onClick={() => approve(policyPlan(next))}>
              Save policy
            </Button>
          </div>
        </Panel>

        <Panel label="Gas sponsorship" aside={<Fuel className="size-3.5 text-dim" />}>
          <div className="space-y-5 p-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm">Use the Klyro paymaster</p>
                <p className="mt-1 text-xs text-dim">The relayer pays network fees. You need no SOL to act on-chain.</p>
              </div>
              <Toggle on={sponsor.enabled} onChange={(v) => approve(sponsorPlan(v))} label="Gas sponsorship" />
            </div>
            <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-line bg-line">
              {[
                ['Max fee / tx', `${fmtSol(sponsor.maxFeeLamports, 6)}`],
                ['Daily cap', `${sponsor.dailyTxCap} tx`],
                ['Used today', `${sponsoredToday} tx`],
              ].map(([k, v]) => (
                <div key={k} className="bg-ink p-3">
                  <dt className="micro">{k}</dt>
                  <dd className="mt-1 font-mono text-sm">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-dim">Caps are set by the sponsoring app. Over the cap, fees fall back to your vault.</p>
          </div>
        </Panel>
      </div>

      <Panel label="This device" className="mt-5">
        <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-xl text-sm text-dim">
            Klyro stores account metadata and queued actions in this browser. Clearing it does not delete your passkey; remove that from your
            device settings.
          </p>
          <Button
            variant="danger"
            onClick={() => {
              if (confirm('Remove all Klyro data from this browser?')) resetDevice()
            }}
          >
            Clear local data
          </Button>
        </div>
      </Panel>
    </>
  )
}
