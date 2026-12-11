<p align="center"><img src="docs/assets/chathound-icon.png" alt="ChatHound" width="120" /></p>

# ChatHound

**Self-hosted AI helpdesk for e-commerce merchants.** Unified inbox (email + website widget), order context beside every conversation, and AI replies powered by *your own* model key — your customer data never leaves your server.

> Status: v1.7.0. Plan: [docs/plan.md](docs/plan.md), implementation notes: [docs/architecture.md](docs/architecture.md) (Chinese).

[简体中文](README.zh-CN.md)

## Why

Helpdesk SaaS charges per AI resolution and keeps your customer data on their cloud. ChatHound is the self-hosted alternative built for stores:

- **Data stays home.** Conversations, customers and order snapshots live on your server. The only thing sent to a model provider is the context needed to draft a reply — auditable, and switchable off.
- **BYOK AI.** Bring your own key (the Claude API natively, or any OpenAI-compatible endpoint: OpenAI, gateways, Workers AI, or a local Ollama). No per-resolution pricing; you see token usage and estimated cost per conversation.
- **E-commerce native.** Open a conversation and see the customer's orders, tracking and history. The AI answers order/tracking/policy questions by calling tools against real store data — if it can't verify, it hands over to a human instead of guessing.

## AI guardrails (built into the code, not just the prompt)

| Tier | Cases | Behaviour |
|---|---|---|
| A — auto-reply | Order status, tracking, returns/shipping policy | AI reads real data via tools and replies; unverifiable → human |
| B — draft | Product questions, sizing advice | AI drafts, agent sends with one click |
| C — draft only | Refunds, discounts, promises, complaints | AI drafts, human must confirm; auto-send is impossible by design |

Every AI action is logged (context used, tools called, tokens, cost, outcome).

## Features

- Unified inbox: email (IMAP or inbound webhook) + website widget, assignment, teams, tags, internal notes with @mentions, canned responses, bulk actions, full-text search
- Saved views, a ⌘K command palette, an in-app notification center, keyboard shortcuts, a getting-started checklist
- Customer sidebar: profile, orders, tracking, conversation history; widget order lookup and return/exchange requests
- Shopify / WooCommerce order sync (read-only snapshots), history import, CatalogHound product catalog
- Knowledge base (policies, FAQ, product catalog) with RAG retrieval
- Intent classification, tiered AI replies, usage & cost dashboard and budgets
- Automation rules, business hours, SLA targets, auto-assignment (store or team), webhooks, API tokens
- CSAT surveys, team and AI reports; store-scoped agents, two-factor sign-in, audit log
- English/Chinese UI, dark mode, single Docker image + compose, S3-compatible attachment storage, Prometheus metrics

Roadmap: [docs/roadmap.md](docs/roadmap.md); original plan: [docs/plan.md](docs/plan.md).

## Quick start

```bash
mkdir chathound && cd chathound
curl -fsSLo docker-compose.yml https://github.com/playwjj/chathound/releases/latest/download/docker-compose.yml
curl -fsSLo .env https://github.com/playwjj/chathound/releases/latest/download/env.example
# edit .env: change all passwords, set SECRET_KEY to `openssl rand -base64 48` output
docker compose up -d
```

## Development

pnpm monorepo: `apps/api` (NestJS), `apps/web` (Vue 3), `apps/widget` (embeddable chat widget). MariaDB.

```bash
pnpm install
# a MariaDB for development and tests
docker run -d --name chathound-db -e MARIADB_ROOT_PASSWORD=root -e MARIADB_USER=chathound \
  -e MARIADB_PASSWORD=devpass -e MARIADB_DATABASE=chathound -p 13307:3306 mariadb:11.4
docker exec chathound-db mariadb -uroot -proot -e "CREATE DATABASE chathound_test; GRANT ALL ON chathound_test.* TO 'chathound'@'%'"

# API on :3000 (serves the built console and widget too)
cd apps/api && DB_PORT=13307 DB_PASSWORD=devpass SECRET_KEY=$(openssl rand -base64 48) ADMIN_PASSWORD=<choose one> pnpm dev
# console with hot reload on :5173 (proxies /v1 to :3000)
pnpm --filter @chathound/web dev

pnpm test        # API end-to-end tests (TEST_DB_PORT=13307 TEST_DB_PASSWORD=devpass by default)
# browser tests against a running instance started with CHATHOUND_FAKE_EXTERNAL=1 on a throwaway database
E2E_BASE_URL=http://localhost:3300 pnpm e2e
pnpm typecheck && pnpm build
```

Backups: [`scripts/backup.sh`](scripts/backup.sh) dumps the database and attachments of a compose install.

## License

MIT © 2026 playwjj
