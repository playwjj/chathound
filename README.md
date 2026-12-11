# ChatHound

**Self-hosted AI helpdesk for e-commerce merchants.** Unified inbox (email + website widget), order context beside every conversation, and AI replies powered by *your own* model key — your customer data never leaves your server.

> Status: early development. The v1 plan is in [docs/plan.md](docs/plan.md) (Chinese). Not production-ready yet.

[简体中文](README.zh-CN.md)

## Why

Helpdesk SaaS charges per AI resolution and keeps your customer data on their cloud. ChatHound is the self-hosted alternative built for stores:

- **Data stays home.** Conversations, customers and order snapshots live on your server. The only thing sent to a model provider is the context needed to draft a reply — auditable, and switchable off.
- **BYOK AI.** Bring your own key (any OpenAI-compatible endpoint: OpenAI, gateways, Workers AI, or a local Ollama). No per-resolution pricing; you see token usage and estimated cost per conversation.
- **E-commerce native.** Open a conversation and see the customer's orders, tracking and history. The AI answers order/tracking/policy questions by calling tools against real store data — if it can't verify, it hands over to a human instead of guessing.

## AI guardrails (built into the code, not just the prompt)

| Tier | Cases | Behaviour |
|---|---|---|
| A — auto-reply | Order status, tracking, returns/shipping policy | AI reads real data via tools and replies; unverifiable → human |
| B — draft | Product questions, sizing advice | AI drafts, agent sends with one click |
| C — draft only | Refunds, discounts, promises, complaints | AI drafts, human must confirm; auto-send is impossible by design |

Every AI action is logged (context used, tools called, tokens, cost, outcome).

## Planned v1

- Unified inbox: email + website widget, assignment, tags, internal notes, macros, search
- Customer sidebar: profile, orders, tracking, conversation history
- Shopify / WooCommerce order sync (read-only snapshots)
- Knowledge base (policies, FAQ, product catalog) with RAG retrieval
- Intent classification, tiered AI replies, usage & cost dashboard
- Basic automation rules, business hours, auto-replies
- English/Chinese UI, dark mode, single Docker image + compose

Roadmap and milestones: [docs/plan.md](docs/plan.md).

## Quick start (once v1 ships)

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
pnpm dev
```

## License

MIT © 2026 playwjj
