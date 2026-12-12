# Security Policy

Klyro is a wallet that holds and moves money. Security reports are our first priority.

## Status

The Soroban account contract and the rest of Klyro are **not audited**. See [`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md) for known findings and trust assumptions.

## Reporting a vulnerability

**Do not open a public issue.** Report privately through GitHub: the repository's **Security** tab, then **Report a vulnerability**.

Include:

- what is affected (contract, backend route, SDK, frontend) and on which network;
- steps to reproduce, or a proof of concept on **testnet**;
- the impact you expect.

We aim to acknowledge a report within 3 days and to agree on a fix and disclosure date with you. Please give us a reasonable time to fix the issue before you disclose it.

## In scope

- `contracts/stellar/` (account and factory), and the other contracts in `contracts/`
- the relayer, paymaster, recovery, bridge and CCTP code in `backend/`
- `@klyro/sdk` signing and verification
- passkey and session handling in `frontend/`

## Out of scope

- attacks that need a compromised device or passkey
- third-party services (Circle, NEAR Intents, RPC providers), unless Klyro uses them unsafely
- testing against mainnet funds or other users' accounts
