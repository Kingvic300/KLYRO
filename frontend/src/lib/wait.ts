/** How long a swap through the bridge really takes, from what Klyro has seen. The bridge's own estimate (often under a minute) is far too short. */
export const bridgeWait = (...chains: (string | undefined)[]) => (chains.includes('btc') ? '20 to 60 minutes' : '2 to 4 minutes')
