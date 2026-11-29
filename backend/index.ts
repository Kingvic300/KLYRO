/**
 * Klyro server entry. Holds every secret the browser must never see.
 * Canonical API under /v1; the routes the frontend already calls (/health, /assistant/chat,
 * naira and email stubs) stay at the root. See docs/API_CONTRACT.md.
 */
import { main } from './src/main'

await main()
