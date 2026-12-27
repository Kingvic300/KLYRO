/** The console's one Refresh: everything on screen that loads from the server signs up here and loads again together. */

/** Loads again; false when it could not. */
type Again = () => Promise<boolean>
const live = new Set<Again>()

export const onRefresh = (f: Again) => (live.add(f), () => void live.delete(f))

/** Loads everything on screen again. Resolves to how many parts could not be loaded. */
export const refreshAll = async () => (await Promise.all([...live].map((f) => f()))).filter((ok) => !ok).length
