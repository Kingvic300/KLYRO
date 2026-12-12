# Contributing to Klyro

Thanks for helping. This file covers how to pick up work, set up, and get a pull request merged.

## Picking up an issue

- Look for issues labelled `good first issue` or `help wanted`.
- Comment on the issue before you start, and wait to be assigned, so two people don't do the same work.
- If you want to change something with no issue, open one first and describe the change.

## Setup

Requirements: Node.js 22+, Postgres 16, Redis 7+. For contracts: Rust and the Stellar CLI.

```bash
npm install
cp backend/.env.example backend/.env
createdb klyro_dev && createdb klyro_test
npm run migrate -w backend
npm run server   # backend on http://127.0.0.1:8787
npm run dev      # frontend on http://localhost:5180
```

Use Stellar **testnet** for development. See [docs/NETWORKS.md](docs/NETWORKS.md) for which features work on testnet vs mainnet, the flags that control them, and how to fund a testnet account with USDC. Never put real keys or mainnet secrets in code, tests or issues.

## Before you open a pull request

```bash
npm run lint
npm run build
npm test
npm test -w backend            # if you touched the backend (needs Postgres and Redis)
npm run test:stellar -w backend
```

- One change per pull request. Keep it small enough to review.
- Add or update tests for what you changed.
- Write commit messages in [Conventional Commits](https://www.conventionalcommits.org/) form, for example `fix(stellar): refuse an expired session key`.
- In the pull request, link the issue (`Closes #123`), say what changed and how you tested it, and add screenshots for UI changes.

## Areas that need extra care

Changes to `contracts/`, the relayer, the paymaster, recovery or anything that signs or moves money get a closer review and may take longer. Explain the security impact in the pull request.

## Conduct

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).
