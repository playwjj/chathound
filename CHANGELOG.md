# Changelog

All notable changes to ChatHound, in plain language. [简体中文](CHANGELOG.zh-CN.md)

## 2.3.0 — 2026-12-24

- **QuoteHound connection**: wholesale stores can connect QuoteHound under Settings → Store connections. The conversation sidebar then shows the customer's latest quotations — number, status, total, validity — with a link to open them. Read-only, read live, and only for customers with a verified email; the AI does not see them. In return the customer's history in QuoteHound lists their conversations with a link; the subject and text stay in ChatHound.

Upgrading: no migrations. Needs QuoteHound 1.1 or later.

## 2.2.2 — 2026-12-20

- The Mentions folder lists open conversations, like its count and the other folders; the status tabs above the list show pending, resolved or all of them.

## 2.2.1 — 2026-12-20

Fixes from the 2.2.0 acceptance run.

- **Copilot really makes no model call**: its article suggestions now always use keyword search. Before, a store with an embedding model sent one unrecorded embedding request each time the panel opened.
- **SLA "breached" means overdue now**: Copilot and the Live dashboard count a conversation as breached as soon as its reply is past due, even before the SLA job marks it. A conversation that breached earlier and has been answered since no longer shows as breached.
- **Live dashboard numbers add up**: system messages such as survey invitations are no longer counted as agent replies, so "agent replies" equals the sum of the agents' replies and the AI share is no longer too low. Replies a person sent from an AI draft count as that person's. With several stores in one time zone, "today" uses that zone; stores in different zones fall back to UTC, and the page says so.
- **Push for repeat messages**: a new customer message in a conversation that already has an unread notification is pushed again if the previous one is at least a minute old. Bursts of messages still give one notification. Push notifications now show only what happened and the conversation number, without colleagues' names.
- Push subscriptions are accepted only for the push services' own hosts (FCM, Mozilla autopush, Apple, Windows WNS), not any address under those companies' domains.
- The Watching and Mentions counts match their folders (open conversations). Deactivated agents no longer join a conversation when @mentioned.
- Copilot flags partly refunded orders.
- Page-specific chat greetings are chosen again each time the chat opens, so single-page stores get the right greeting after navigating.

Upgrading: no migrations, nothing to configure. Current Chrome, Edge, Firefox and Safari all use the listed hosts; a device registered at any other address is dropped at its next notification and has to turn push on again.

## 2.2.0 — 2026-12-19

The agent's workbench: less looking things up, less waiting, fewer misses.

- **Copilot panel**: the conversation sidebar now opens with what matters for this conversation — the order was cancelled or refunded, hasn't shipped after N days, the parcel is delivered but the customer is still asking, a shipment problem or a parcel with no scan for days; the customer's 3rd conversation this week, a low rating last time, the SLA is breached or due soon. Below that: up to three canned responses and help articles that fit the latest message, each one click to insert. Rules only — no model call and no cost.
- **Live dashboard** (Reports → Live): who is signed in and online, open conversations and replies today per agent; unassigned and waiting conversations, the longest wait, needs-human; SLA breached and due within 30 minutes; today's new and resolved conversations, AI auto-replies and their share, median first response — "today" in the store's time zone. Refreshes every 15 seconds.
- **Conversation participants**: follow a conversation (or add a colleague) from the sidebar and get its new-message notifications without owning it; people you @mention in a note join automatically. The new **Watching** folder lists what you follow. Only agents with access to the store can be added.
- **Push notifications**: turn them on per device under Profile and get mentions, assignments, new messages (yours or followed) and SLA breaches even with the console closed. Notifications show the conversation number only — never the message or the customer's details. Sending goes only to the browsers' push services (Google, Mozilla, Apple, Microsoft); signing out turns them off on that device.
- **Page-specific greetings**: the website chat can greet differently by page — "path contains" or "path starts with" rules (e.g. `/products/` → "Questions about this product?"), first match wins, everything else keeps the normal greeting.
- Fixes from 2.1.0: a signed identify call carrying a field visitors may not set is now refused *before* anything changes (it used to verify the visitor and then report an error); links between articles inside the chat widget stay plain text when the help center is off instead of pointing into the console. `rotate-secrets` now also re-encrypts the shipment-status key.

Upgrading: migrations run on start (two new tables: conversation participants and push subscriptions). Push needs the console on HTTPS. Nothing else to configure.

## 2.1.0 — 2026-12-19

Putting 2.0 to work.

- **Filter and automate by custom attributes**: the inbox filter and saved views can match conversation or customer attributes (is, is not, has a value, is empty; greater/less than for numbers and dates). Automation rules can use them as conditions and set conversation attributes as an action (e.g. membership = gold → high priority, VIP team). Macros can insert `{{conversation.attr.<key>}}` and `{{customer.attr.<key>}}`. Values are indexed, so filtering 100,000 conversations stays well under a third of a second.
- **Verified visitors in the chat**: turn on identity verification on a website chat and your store signs the logged-in customer's email (HMAC-SHA256 with a secret only the store and ChatHound know). A correctly signed visitor is treated as that verified customer — order questions work in the chat and their earlier anonymous chat moves along. Wrong, altered or expired signatures stay unverified, are logged, and never merge anything. The channel page gives a ready Shopify Liquid snippet; the WooCommerce plugin (1.1) signs automatically once you paste the secret. The secret can be rotated at any time.
- **Visitor fields (pre-chat form)**: mark a customer attribute "Visitors can fill it in" and it appears in the chat's contact form (and can be passed by the store page); visitors cannot set any other attribute.
- **Help center that tells you what to write**: searches that found nothing are listed in Settings → Help center (just the words and a count — terms that look like an email address or an order number are dropped), each with **Write an article**. The editor can **Draft with AI** from your knowledge base, marking missing facts as [TODO]; nothing is published until a person ticks Publish and saves.
- **Help center for search engines**: `/help/<address>/sitemap.xml`, canonical links, Article structured data; crawler visits no longer count as views; search result pages are not cached.
- **Article languages**: give a published article a language; the help center shows a language switch and the widget suggests articles in the visitor's browser language (articles without a language show everywhere).
- **Where's my parcel**: connect your own 17TRACK or AfterShip account (Settings → Store connections → Shipment status) and the sidebar shows each parcel's status, last scan and expected delivery; the AI's order answers use it too. Only tracking numbers and carrier names are sent, results are cached for an hour, and the AI trust centre says which service is used.
- Links between articles (`[Returns](returns-and-exchanges)` or `/help/...`) now work inside the chat widget instead of turning into plain text.

Upgrading: migrations run on start (new tables for the attribute index, search misses and shipment status, and a few new columns; existing attribute values are indexed during the migration). Nothing changes until you turn the new options on. WooCommerce stores that want verified visitors update the plugin to 1.1.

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
