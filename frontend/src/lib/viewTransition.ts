/** Unique per transaction, so a history row's face can grow into the receipt page's icon. */
export const txTransitionName = (tx: string) => `tx-${tx.replace(/[^a-zA-Z0-9_-]/g, '')}`
