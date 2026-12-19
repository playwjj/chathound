# Changelog

All notable changes to ChatHound, in plain language. [简体中文](CHANGELOG.zh-CN.md)

## 2.0.0 — 2026-12-19

Self-service and richer context.

- **Public help center**: tick "Publish to the help center" on any written knowledge-base article, give it a section, and it appears at `/help/<your-address>`: a fast, plain page with search, categories, related articles and a "Was this helpful?" vote. Internal articles, product entries and saved replies are never published. Turn it on and choose the address, title, colour and contact link under Settings → Help center.
- **Answers before a chat**: the chat widget now shows your most-read articles when it opens and suggests matching ones while the visitor types. Visitors read the article inside the widget; "Yes, thanks" counts as a chat avoided, "No, chat with us" takes them straight back to the message box. Can be switched off per widget.
- **Help center numbers**: views, searches, helpful votes and chats avoided, per article, for the last 30 days (Settings → Help center).
- **Custom attributes**: define your own fields for conversations and customers — text, number, date, list, checkbox or link (warranty number, membership level, VIP since…). Agents fill them in the sidebar; the API returns them as `customAttributes` (the `conversation.created` webhook includes the customer's), and `PUT /v1/conversations/{id}/attributes` / `PUT /v1/customers/{id}/attributes` set them.
- **Tracking links for every shipment**: when the store reports a tracking number without a link (common with WooCommerce), ChatHound recognises the carrier (UPS, USPS, FedEx, DHL, Royal Mail, Canada Post, Australia Post, Deutsche Post, SF Express, China Post/EMS, YunExpress, DPD, GLS, PostNL) and builds one; unknown carriers get a universal tracking page. The sidebar, the AI's order answers and the `{{order.tracking_url}}` macro all use it.
- The widget settings now include the existing "Offer the return or exchange form" switch, which could only be changed through the API before.

Upgrading: migrations run on start (two new tables, a few new columns); nothing to configure — the help center stays off until you turn it on.

## 1.12.1 — 2026-12-12

- Satisfaction-survey emails are no longer stuck behind bulk background jobs.
- Importing a large knowledge base is steadier — indexing now works in bounded batches instead of one huge request.

## 1.12.0 — 2026-12-12

- **Live stock answers**: if you connect CatalogHound, the AI can check current stock and expected restock dates when customers ask, instead of relying on yesterday's synced copy.
- **One-click widget install**: the settings page generates a ready-to-paste snippet for Shopify, and a single-file WordPress plugin is included for WooCommerce stores.

## 1.11.0 — 2026-12-12

- **AI trust centre**: one page that shows, in plain words, what the AI may answer on its own, what it only drafts, and what it never sends — plus a traceable list of its recent automatic replies.
- **Read-only demo mode** (`DEMO_MODE=1`): run a public demo where visitors can look around but change nothing; the AI never auto-sends there.
- **Moving from Help Scout or Gorgias**: history import now understands their CSV exports and API JSON, including internal notes and tags.

## 1.10.1 — 2026-12-12

- **First-run setup wizard**: four skippable steps — connect your store, connect email, set up AI, add knowledge — so a new install reaches its first AI reply without reading docs.
- **Email deliverability check**: enter your sending domain and ChatHound checks SPF/DKIM/DMARC, tells you what's missing and what record to add; each mailbox gets a "send test email" button.
- (1.10.0 was tagged the same day but its build failed; use 1.10.1 — it contains everything 1.10.0 was meant to ship.)

## 1.9.0 — 2026-12-12

- **AI provider presets**: pick OpenAI, DeepSeek, Qwen, Cloudflare Workers AI or Ollama and the address and recommended model are filled in — you only paste your key.
- Connection-test failures now explain themselves: invalid key, quota/rate limit, wrong address or model, provider outage.
- Fixed a trap where saving AI settings could overwrite your stored key with its masked display value.

## 1.8.2 — 2026-12-12

- Knowledge-base search no longer hangs when the embedding service stalls: it falls back to keyword results within seconds.

## 1.8.1 — 2026-12-12

- The console loads noticeably faster (compressed assets with proper caching, especially over slow tunnels).
- The getting-started checklist now counts progress correctly for every store.

## 1.8.0 — 2026-12-12

- ChatHound got its logo across the console, sign-in page and README.
- Faster inbox and search on large data sets (tested at 100k conversations / 1M messages).
- Data-retention policy: old resolved conversations, AI run details and audit logs can be cleaned up automatically, per store.
- Run multiple instances safely (web/worker split, readiness checks, graceful shutdown) and rotate the encryption key from the command line.

## 1.7.0 — 2026-12-12

- **Teams**: group agents, hand conversations to a team, auto-assign within the team, team folders and report breakdowns.
- **Saved views**: store your inbox filters as named views, personal or shared, with live counts.
- **Notification centre**: mentions, assignments, customer replies and SLA breaches in one bell.
- **Command palette (⌘K)**: search conversations, customers, orders and articles from anywhere.
- Getting-started checklist for new admins.

## 1.6.1 — 2026-12-11

- Fixed the Prometheus `/metrics` endpoint being answered by the console page instead of metrics.

## 1.6.0 — 2026-12-11

- **Store-level access**: limit an agent (and their API tokens) to specific stores — conversations, customers, reports and live updates all respect it.
- Attachments can live in S3-compatible object storage (AWS S3, Cloudflare R2, MinIO…); downloads still go through ChatHound's permission checks.
- Native Claude (Anthropic) support alongside OpenAI-compatible providers.
- Customers can start a return/exchange request from the widget, with photos; approval stays with your team.
- Prometheus metrics for monitoring: job backlog, AI latency/errors, email failures.

## 1.5.0 — 2026-12-11

- **System health page** with admin alert emails and a console banner when something breaks.
- **AI monthly budget**: set a cap; when it's hit, AI pauses and hands over to humans instead of silently spending.
- Reply translation into the customer's language, keeping the original.
- AI quality report: how ready auto-reply is, and which knowledge is missing.
- Fixed IMAP first sync so old mail outside the window can't sneak in on later polls.

## 1.4.0 — 2026-12-11

- Customers can send photos/PDFs in the widget and download files you send them; thumbnails in the console.
- Search conversations by order number; quick tag filters; CSV exports.

## 1.3.0 — 2026-12-11

- Customer data export and erasure (for privacy requests).
- Agents get email notifications for mentions and assignments.
- Customers can rate the chat inside the widget; resolved chats stay visible to them.

## 1.2.0 — 2026-12-11

- **CSAT surveys** after a conversation is resolved, plus a team performance report.
- **SLA timers** with business-hours clock and one-time escalation; route conversations by order amount.
- AI rewrite in the composer (tone, proofreading).
- **History import** from MBOX/CSV/JSON, idempotent and triggering no replies.
- **CatalogHound integration**: published products with prices and stock flow into the knowledge base.
- Agent availability with load-balanced auto-assignment, bulk actions, keyboard shortcuts, customer/conversation merge.

## 1.1.0 — 2026-12-11

- Tag only, no image: its content shipped as part of 1.2.0 the same day. Install 1.2.0 or later.

## 1.0.0 — 2026-12-11

First release.

- Unified inbox for email (forwarding or IMAP) and the website widget, with order context from Shopify/WooCommerce beside every conversation.
- **Bring your own AI key** (OpenAI-compatible) with three-tier guardrails: factual questions may auto-reply with citations, general questions become drafts, refunds/discounts/promises are never auto-sent. Every AI action is audited.
- Knowledge base with semantic search and keyword fallback; automation rules; outbound webhooks.
- Two-factor sign-in (TOTP), role-based permissions, dark mode, English/简体中文 console.
- Single Docker image (amd64 + arm64); your data stays on your server.
