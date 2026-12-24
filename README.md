<p align="center"><img src="docs/assets/chathound-icon.png" alt="ChatHound" width="120" /></p>

<h1 align="center">ChatHound</h1>

<p align="center"><strong>Self-hosted AI helpdesk for e-commerce merchants.</strong><br/>
Unified inbox (email + website widget), order context beside every conversation, and AI replies powered by <em>your own</em> model key — your customer data never leaves your server.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/playwjj/chathound" alt="License: MIT" /></a>
  <a href="https://github.com/playwjj/chathound/releases"><img src="https://img.shields.io/github/v/release/playwjj/chathound" alt="Latest release" /></a>
  <a href="https://hub.docker.com/r/passport888/chathound"><img src="https://img.shields.io/docker/pulls/passport888/chathound" alt="Docker pulls" /></a>
  <a href="https://hub.docker.com/r/passport888/chathound"><img src="https://img.shields.io/docker/v/passport888/chathound?label=docker" alt="Docker image version" /></a>
</p>

<p align="center"><a href="README.zh-CN.md">简体中文</a> · <a href="docs/plan.md">Plan</a> · <a href="docs/architecture.md">Architecture</a> · <a href="docs/roadmap.md">Roadmap</a> · <a href="CHANGELOG.md">Changelog</a></p>

![ChatHound conversation view](docs/assets/screenshot-conversation.png)

| Inbox | AI settings (BYOK) |
|---|---|
| ![Inbox](docs/assets/screenshot-inbox.png) | ![AI settings](docs/assets/screenshot-ai-settings.png) |
| **Reports** | **Knowledge base** |
| ![Reports](docs/assets/screenshot-reports.png) | ![Knowledge base](docs/assets/screenshot-knowledge.png) |

**Live demo (read-only):** [https://3051-agqxkyrqos36ylvwptoptfgzqe.instabox.tech](https://3051-agqxkyrqos36ylvwptoptfgzqe.instabox.tech) — sign in as `demo` / `demo1234` and look around; changes are disabled. Run your own demo the same way with `DEMO_MODE=1`.

## Why ChatHound

Helpdesk SaaS charges per AI resolution and keeps your customer data on their cloud. ChatHound is the self-hosted alternative built for stores:

- **Setup wizard** — first run guides you through connecting your shop, email, AI and knowledge base, each step skippable; an SPF/DKIM/DMARC deliverability check and test-email button live in Settings → Channels.
- **Data stays home.** Conversations, customers and order snapshots live on your server. The only thing sent to a model provider is the context needed to draft a reply — auditable, and switchable off.
- **BYOK AI.** Bring your own key (the Claude API natively, or any OpenAI-compatible endpoint: OpenAI, gateways, Workers AI, or a local Ollama). No per-resolution pricing; you see token usage and estimated cost per conversation.
- **E-commerce native.** Open a conversation and see the customer's orders, tracking and history. The AI answers order/tracking/policy questions by calling tools against real store data — if it can't verify, it hands over to a human instead of guessing.

## AI guardrails (built into the code, not just the prompt)

| Tier | Cases | Behaviour |
|---|---|---|
| A — auto-reply | Order status, tracking, returns/shipping policy | AI reads real data via tools and replies; unverifiable → human |
| B — draft | Product questions, sizing advice | AI drafts, agent sends with one click |
| C — draft only | Refunds, discounts, promises, complaints | AI drafts, human must confirm; auto-send is impossible by design |

Every AI action is logged (context used, tools called, tokens, cost, outcome). Tier A intents can be switched off per store; the tier boundaries themselves are not configurable — that is the point. **Settings → AI trust centre** shows the tiers in plain language, the current switches, what the AI did in the last 30 days (auto-sent / drafts / handed to a human), and every recent automatic reply with its sources and a link to the conversation.

## Features

- **Unified inbox** — email (IMAP polling or inbound webhook) + website widget, assignment, teams, tags, internal notes with @mentions, canned responses, bulk actions, full-text search
- **Agent console** — copilot panel (order and shipment alerts, repeat-contact / low-rating / SLA hints, suggested canned responses and articles), saved views, ⌘K command palette, notification center with push notifications, conversation participants and a Watching folder, keyboard shortcuts, getting-started checklist, presence and auto-assignment
- **Customer sidebar** — profile, orders, tracking links (carrier recognised when the store gives only a number) and live shipment status (17TRACK / AfterShip, your own key), custom attributes, conversation history; widget order lookup, signed visitor identity and return/exchange requests
- **Store connections** — Shopify / WooCommerce order sync (read-only snapshots), CatalogHound product catalog, QuoteHound quotations
- **Knowledge base & help center** — policies, FAQ and product catalog with RAG retrieval (keyword fallback when embeddings are unavailable); publish articles to a public help center at `/help/<address>` and have the widget suggest them before a chat starts (per language), with views, votes, chats-avoided counts, searches with no results and AI-drafted articles for them
- **AI** — intent classification, tiered replies and drafts, rewrite/translate/summarize, usage & cost dashboard with budgets
- **Operations** — automation rules (including order-amount routing and custom-attribute conditions/actions), attribute filters in views, business hours, SLA targets with auto-escalation, CSAT surveys, live dashboard, team and AI reports
- **History import** — MBOX, generic CSV/JSON, and Help Scout / Gorgias exports: their report & analytics CSV columns are recognised, and API JSON (Help Scout threads, Gorgias messages, internal notes included) imports full thread history. Note their UI CSV exports contain no message bodies (Gorgias analytics has public message text); attachment files are not in those exports, so file names are noted in the message. Imports trigger no AI, automation or mail, and re-running a file skips what is already there
- **Platform** — English/Chinese UI, dark mode, store-scoped agents, two-factor sign-in, audit log, webhooks, API tokens, S3-compatible attachment storage, Prometheus metrics, single Docker image + compose

## Quick start

You need a server with Docker. Three steps:

```bash
mkdir chathound && cd chathound
curl -fsSLo docker-compose.yml https://github.com/playwjj/chathound/releases/latest/download/docker-compose.yml
curl -fsSLo .env https://github.com/playwjj/chathound/releases/latest/download/env.example
# edit .env: change all passwords, set SECRET_KEY to `openssl rand -base64 48` output
docker compose up -d
```

Then open `http://your-server:3000`, sign in with the admin account from `.env`, and follow the getting-started checklist: create a store, connect email/widget, add your AI key, import your policies into the knowledge base.

Put it behind HTTPS (any reverse proxy) before exposing it to the internet, and set `PUBLIC_URL` / `COOKIE_SECURE=true` accordingly.

## Configuration

### AI (BYOK)

Settings → AI. Three model slots, each with a connection test:

- **Main model** — drafts and auto-replies. Claude API natively, or any OpenAI-compatible endpoint.
- **Fast model** (optional) — classification and translation; point it at a cheaper/faster model.
- **Embedding model** (optional) — semantic knowledge-base search. Without it, search falls back to keywords and the UI says so.

Keys are encrypted at rest and never shown again. Set per-model token prices to get cost estimates and budget alerts.

### Email

Settings → Channels. Two ways in, one way out:

- **Inbound:** IMAP polling of a mailbox, or forwarding to the channel's inbound webhook.
- **Outbound:** your own SMTP server or a transactional provider (e.g. Resend). Verify your sending domain (DKIM/SPF) with the provider — deliverability is yours, by design.

### Store connections

Settings → Store connections. All read-only; ChatHound never writes to your store.

- **Shopify** — custom app access token, or Client ID + Client secret with automatic token renewal. `read_orders` is required; without `read_customers` orders still sync (matched to customers by email) with a visible warning.
- **WooCommerce** — consumer key/secret from the REST API settings.
- **CatalogHound** — scoped API token; products flow into the knowledge base, and the AI checks **live stock / restock ETA** through CatalogHound when customers ask about availability (cited, never guessed; honest fallback when not connected).
- **Shipment status** (optional) — your own 17TRACK or AfterShip API key. Only tracking numbers and carrier names are sent; answers are cached for an hour and used by the sidebar and the AI's order answers.
- **QuoteHound** (1.1 or later) — the address and its `CHATHOUND_TOKEN`. Agents see the latest quotations of customers with a verified email (number, status, total, validity), read live and never stored. QuoteHound is told that a conversation took place — email, number, channel, start and a link, never the subject or text. The AI does not see quotations.

### Help center

Settings → Help center: choose an address (`/help/<address>`), turn it on, and tick **Publish to the help center** on the knowledge-base articles customers should see. Pages are plain server-rendered HTML (searchable, no scripts, with `sitemap.xml`, canonical links and Article structured data); the widget suggests the same articles. Give articles a language to get a language switch. Put the help center on your store's own domain by proxying `/help/` to ChatHound, or link to it as is.

### Website widget

Create a widget channel and paste the snippet it gives you before `</body>` in your theme:

```html
<script src="https://your-chathound.example.com/widget/widget.js" data-channel="wg_..." async></script>
```

The channel page has one-click install tabs: **Shopify** (Custom liquid / app-embed snippet, no app install) and **WooCommerce** (single-file plugin in [`integrations/woocommerce/`](integrations/woocommerce/) — upload, activate, paste your ChatHound URL + channel key under Settings → ChatHound).

**Page-specific greetings**: in the channel settings, add "path contains" / "path starts with" rules to greet visitors differently on, say, product pages; the first matching rule wins.

**Push notifications** (Profile → Push notifications) need the console served over HTTPS. Only the conversation number is sent, and only to browser push services.

**Verified visitors**: on the channel's *Identity verification* tab, generate a secret. The store page then signs the logged-in customer: `identifierHash = HMAC-SHA256(secret, "<lowercased email>:<expires>")`, set as `window.ChatHoundSettings = { identity: { email, expires, identifierHash } }` before the snippet (the tab has a ready Shopify Liquid version; the WooCommerce plugin does it when you paste the secret). Signed visitors are treated as verified customers; anything else stays an unverified claim.

## Upgrading & backups

```bash
docker compose pull && docker compose up -d
```

Migrations run automatically on start. [`scripts/backup.sh`](scripts/backup.sh) (also attached to each release) dumps the database and attachments of a compose install — schedule it, and test a restore once.

## FAQ

**Where does my data live?**
On your server: MariaDB for structured data, local disk (or S3-compatible storage) for attachments. The only outbound calls are to the model endpoint you configured, your store APIs, and your mail provider.

**Does it need a public domain?**
The console works on a LAN/VPN. The widget and inbound email webhook need a public HTTPS URL; IMAP polling does not.

**What does the AI cost?**
Whatever your model provider charges you — ChatHound adds no per-resolution fee. Token usage and estimated cost are tracked per conversation, with budget alerts.

**Can the AI refund a customer on its own?**
No. Refunds, discounts and promises are tier C: the AI can only draft, a human must send. This is enforced in code, not just in the prompt.

**Which languages?**
Console UI in English and Chinese; AI replies follow the customer's language.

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

## License

MIT © 2026 playwjj
