import { Klyro } from '@klyro/sdk'

const klyro = new Klyro({ cluster: 'devnet', apiUrl: '/api' })

export async function pay(merchant: string, amount: number) {
  const wallet = await klyro.connect({ create: true })
  const tx = wallet.prepare.transfer({ to: merchant, amount, memo: 'Order #1042' })
  const { summary, risks, blocked } = tx.explain()
  if (blocked) throw new Error(risks.filter((r) => r.level === 'block').map((r) => r.text).join(' '))
  console.log(summary)
  return wallet.approve(tx)
}
