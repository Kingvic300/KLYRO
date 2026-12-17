/** The Gno client libraries use Node's Buffer, which browsers do not have. Import this before them. */
import { Buffer } from 'buffer'

const g = globalThis as { Buffer?: unknown }
g.Buffer ??= Buffer
