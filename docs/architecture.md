# 架构说明

> 总体策划见 [plan.md](plan.md)。本文描述 v1 的实际实现。

## 组成

单 Docker 镜像：API（NestJS 12 + Kysely）、客服台静态文件（Vue 3 + Element Plus）、网站 widget（`/widget/widget.js`）、后台 Worker（同进程，`WORKER_ENABLED=false` 可关）。数据库 MariaDB，不进镜像。

```
顾客 ── 邮件转发(raw RFC822) ──▶ /v1/inbound/email/:key ─┐
顾客 ── 网站 widget ───────────▶ /v1/widget/:key/*  ─────┤
                                                        ▼
                                   conversations / messages ──▶ job: conversation.inbound
客服 ── 管理台 (SSE /v1/events/stream) ◀── EventBus ◀──┘          │
                                                                  ├─ 订单刷新（Shopify/Woo，只读）
                                                                  ├─ AI 意图分类（快模型）→ 档位 A/B/C
                                                                  ├─ 自动化规则 / 营业时间 / 自动回复
                                                                  └─ AI 回复（主模型 + 工具调用）→ 自动发 / 草稿 / 转人工
```

## 代码地图（apps/api/src）

| 目录 | 内容 |
|---|---|
| `auth/` `accounts/` `audit/` | 会话 cookie + API token（`chd_`）、角色/权限点、登录限流、追加写审计 |
| `stores/` | 店铺、渠道（email/widget）、营业时间、自动回复设置；渠道凭证 AES-256-GCM |
| `customers/` | 顾客与身份（`customer_identities`）；保守合并：同店同邮箱 = 同人，widget 留邮箱只记为未验证 claim |
| `conversations/` | 会话/消息/备注/标签/指派/状态/搜索（FULLTEXT）/合并/快捷回复/附件 |
| `email/` | 入站解析（mailparser）、线程归并（In-Reply-To/References → `[#编号]`，且必须同顾客）、防自动回复环路、引用剥离、HTML 清洗；SMTP 出站（nodemailer）、widget 未读回复转邮件 |
| `commerce/` | Shopify（Admin GraphQL）/ WooCommerce（REST）连接器、订单快照、webhook 验签、商品同步进知识库 |
| `ai/` | OpenAI 兼容 provider、`guardrails.ts`（意图表与三档，写死在代码）、分类与回复生成、工具调用、AiRun 审计与用量 |
| `knowledge/` | 知识库条目、分块、向量检索（BYOK embeddings，应用层余弦）、无向量时关键词检索（CJK 双字切分）；配置/更换向量模型时自动重建索引，尚未建索引的条目以关键词分数参与检索 |
| `automation/` | 规则引擎与入站流水线（`pipeline.service.ts`），草稿发送/丢弃、定时任务（解除延后、增量同步） |
| `widget/` | widget 公共接口：访客 token（哈希存储）、来源白名单、限流配额、SSE |
| `jobs/` | 数据库表驱动的 job：重试退避、日志、dedupe、`SKIP LOCKED` 多 worker |

## AI 护栏如何落在代码里

- 意图 → 档位映射在 `ai/guardrails.ts`。商家只能关闭 A 档意图、只能把置信度阈值调高（API 拒绝放宽）。
- 置信度低于阈值的 A 档降为 B；无法解析的分类按置信度 0 处理。
- 自动发送的唯一出口是 `autoSendBlocker()` 返回 null：A 档 + 开关开启 + 无客服在处理（30 分钟内无人工回复）+ 模型未要求转人工 + 至少一个引用，且所有引用都是本次工具调用实际返回的来源 ID。
- A 档任一守卫不通过即转人工（`needs_human`），widget 顾客会收到固定的转人工说明（非模型生成）。
- C 档草稿只能由登录的人发送：API token / 自动化调用 `drafts/:id/send` 返回 403 `human_required`。
- 订单工具从会话侧取顾客身份，模型参数里的订单号必须属于该顾客（同顾客 ID 或同已验证邮箱）；匿名 widget 访客不提供订单工具。
- 顾客消息以 `<customer_message>` 包裹作为数据传给模型；系统指令独立。
- 每次模型调用写 `ai_runs`：上下文摘要、工具调用、引用、token、成本、耗时、处置（auto_sent / draft / sent_as_is / edited / discarded / handoff / error）。

## 接入说明

- **邮件**：在渠道页拿到 `POST /v1/inbound/email/<key>` 与入站密钥（只显示一次）。任何能把原始邮件 POST 出去的转发器都可用（Cloudflare Email Worker、Mailgun/SendGrid 路由、procmail 脚本）。请求体为原始报文，`Content-Type: message/rfc822`，或 JSON `{ "raw": "..." }`；`Authorization: Bearer <入站密钥>`。同一 Message-ID 重复投递是幂等的。
- **CatalogHound**（v1.x）：店铺连接选 CatalogHound，填地址和 API 令牌（catalog.read、inventory.read、orders.read、customers.read，可加 webhooks.manage）。已发布商品版本（描述、规格属性、变体）连同价格与可售库存进知识库；CatalogHound 汇总的各渠道订单（含物流）进订单快照，「在后台打开」跳到 CatalogHound 订单页。「注册 Webhook」会在 CatalogHound 建订阅并保存其签名密钥；订单变更实时更新，商品发布/下架/改价/库存变化会在 1 分钟后刷新商品知识。签名校验 `t=<ts>,v1=<HMAC>`，超过 1 小时的时间戳拒收。订单列表按下单时间倒序同步，已有旧订单的后续变化依赖 webhook。
- **QuoteHound**（v2.3）：店铺连接选 QuoteHound，填地址和令牌（即对方的 `CHATHOUND_TOKEN`，至少 32 位）。报价单不是订单：不进 `order_snapshots`，因此自动化、Copilot 和 AI 都看不到。侧边栏经 `GET /v1/customers/:id/quotations` 实时读取该顾客最近 5 张，只按已验证邮箱查询。反方向：顾客邮箱已知的会话有新消息时，任务 `quotehound.report_conversation` 把会话编号、渠道、邮箱、开始时间和链接报给 QuoteHound，每个会话一次；换了顾客（合并、访客后来通过验证）则再报一次。已报记录存 `external_mappings`（`reported_conversation`）。没有使用通用出站 Webhook，因为它不分店铺，且带主题和正文。删除顾客数据不会删除 QuoteHound 里的记录。
- **IMAP（辅助）**：邮件渠道里可另外开启 IMAP 收信（主机、端口、账号、文件夹，密码加密存储）。每 2 分钟检查一次；首次只拉最近 3 天；邮件留在邮箱里不删除不标记；与转发同时开启时按 Message-ID 去重。进度按 UIDVALIDITY + 最大 UID 记录。
- **Shopify**：Admin API token，或应用的 Client ID + Client secret（client credentials 自动换取并续期 token，适合 Dev Dashboard 应用）；权限 read_orders / read_customers / read_products，API 密钥用于 webhook 验签；连接后点「注册 Webhook」。缺 read_customers（受保护客户数据）时订单照常同步但不含邮箱/顾客，连接上显示警告；此时按顾客邮箱搜索到的订单仍会关联到该顾客，后续同步不会解除已有关联。
- **WooCommerce**：REST API 只读密钥；webhook 密钥由 ChatHound 生成。
- **Widget**：渠道页的 `<script>` 片段贴到主题 `</body>` 前；可设允许的来源。
- **模型**：任意 OpenAI 兼容 base URL（如 `https://api.openai.com/v1`、`http://ollama:11434/v1`）。

## 登录安全

- 双因素登录（TOTP，RFC 6238）：策略 关闭 / 可选 / 所有人必须（设置 → 客服）。管理员必须先给自己开启，才能设为「必须」，避免把自己锁在外面。验证码不可重复使用；错误验证码计入同一登录限流。
- 丢手机：管理员在客服详情里「重置双因素」。唯一的管理员也丢了手机时，在服务器上执行：

```
docker compose exec api node dist/cli.js reset-two-factor <username>
docker compose exec api node dist/cli.js reset-password <username>   # 打印一次性临时密码
docker compose exec api node dist/cli.js unlock <username>           # 清除登录失败锁定
```

## 满意度与团队报表（v1.x）

- **CSAT**：店铺设置里开启后，会话被解决（含「发送并解决」）且曾有回复时，按设定延迟给顾客发一封带评分链接的邮件（经店铺的邮件渠道发出）；延迟期间会话被重新打开则不发；同一会话 24 小时内只发一次。链接是一次性随机令牌（库里只存哈希），打开 `/rate/<token>` 一键 1–5 分并可留言，30 天内可修改。评分写入会话时间线。
- **团队报表**（报表 → 团队与满意度）：新建/解决量、首次响应与解决时长中位数、AI 首答占比、按客服的指派/解决/回复/AI 辅助回复/首次响应/CSAT、评分分布与顾客评价。

## 时效与分流（v1.x）

- **SLA**：店铺设置「需在 N 个营业分钟内回复」。每次顾客来信开始计时（已在等待中则不重置），客服或 AI 回复即停止；系统自动回复不算回复。超时由定时任务每分钟检查，每次等待只升级一次：打 `sla-breached` 标签、标记需人工、可提升优先级与改派，并发出 `conversation.sla_breached` webhook。营业时间外不计时。团队报表统计超时会话数。
- **按订单金额分流**：自动化规则条件「最近订单金额不低于 X」（按订单自身币种比较）。
- **AI 改写**：回复框「AI 改写」——更亲切 / 更正式 / 更简短 / 修正拼写语法，可撤销；只改措辞，不加事实与承诺；记入 AiRun（purpose = rewrite）。

## 历史会话导入（v1.x）

设置 → 导入历史会话。格式：

- **MBOX**（Gmail Takeout、Thunderbird、Apple Mail）：按 In-Reply-To / References 归并线程；从「你方邮箱」（渠道客服地址 + 填写的地址）发出的算客服回复，其余算顾客来信；你方地址之间的内部邮件跳过；可导入附件。流式读取，支持 GB 级文件。
- **CSV**：一行一条消息，列 `conversation_id, message_id, created_at, direction(in/out), customer_email, customer_name, author, subject, body, status, tags`；必填前五个与 body。
- **JSON / NDJSON**：`{"conversations":[{id, subject, status, tags, customer:{email,name}, messages:[{id, createdAt, direction, author, body}]}]}`，或每行一个会话。

导入的会话保留原始时间，默认已解决（CSV/JSON 可带状态），打标签（默认 `imported`）；不触发 AI、自动化、邮件、Webhook、SLA、满意度调查。按原消息 ID 去重，重复导入安全；导入后顾客回复旧邮件会接回原会话。Help Scout / Gorgias 的原生导出需先转成 CSV/JSON（尚未用真实导出样本验证自动识别）。

## 团队协作（v1.2）

- **在线状态与自动分配**：客服在头像菜单切换「在线 / 离开」。店铺开启自动分配后，新会话（没有被规则指派的）交给在线且有回复权限的客服：先看手上待处理/等待中的会话数，最少者优先，相同则给最久没分到的人。
- **批量操作**：会话列表多选后批量解决、改状态、指派、加标签；每条都走普通更新流程（审计、事件、Webhook、CSAT 照常）。
- **快捷键**：j/k 上下切换、e 解决、o 重新打开、a 指派给我、r 回复、n 备注、/ 搜索、? 帮助。
- **合并**：侧边栏「把该顾客合并到…」，会话状态菜单「合并到另一个会话…」。

## 隐私与提醒（v1.3）

- **顾客数据导出 / 删除**（数据主体请求，如 GDPR）：侧边栏「导出数据」下载 JSON（资料、身份、会话与消息、附件清单、订单、评分；不含内部备注与 AI 草稿）；「删除数据」需输入顾客邮箱（无邮箱输入 DELETE）确认，删除会话、消息、附件文件、标签、AiRun、评分、订单快照（含同邮箱未关联的）、身份与映射；审计日志保留记录但清空内容，并新增一条 `customer.erased`。店铺后台的数据不受影响，需在店铺另行处理。
- **客服邮件提醒**：被 @提及、会话被他人或自动化分配给自己时发邮件（经该店铺的邮件渠道），个人设置可分别关闭；自己指派给自己不提醒。
- **widget 内评分**：网站聊天会话解决后（开启 CSAT 时），widget 直接显示 5 个表情评分与可选留言，不需要邮箱；解决后的对话仍在 widget 中可见，访客再发消息开启新会话。

## 附件、搜索与导出（v1.4）

- **widget 附件**：访客可发图片（PNG/JPEG/GIF/WebP/HEIC）和 PDF，单个 ≤10 MB，按访客与 IP 限流；上传记录归属访客，发送时只能附自己上传的文件。访客可在 widget 里看缩略图、下载客服发来的附件（仅限自己会话中对顾客可见的消息；非图片一律下载，文件响应带 sandbox CSP）。客服台图片附件显示缩略图。
- **搜索**：收件箱搜索支持订单号（`1001`、`#1001`、`SO-1001`），命中该订单顾客的会话；侧边栏列出待处理会话里最常用的标签，一点即筛。
- **导出 CSV**：报表 → 团队（按客服）与 AI 运行记录（含 token、成本、处置，不含提示词与输出）；UTF-8 BOM 便于 Excel，单元格防公式注入。

## 运营保障与 AI 质量（v1.5）

- **系统健康**：设置 → 系统健康，列出邮件发送失败、IMAP 错误、店铺连接错误/受限、AI 连续报错（1 小时内 ≥3 次）、AI 预算 80%/100%、反复失败的后台任务。有错误时管理员在客服台顶部看到提示条；每 10 分钟检查，新问题邮件通知有邮箱的管理员（同一问题每天一次；发信本身坏了则只能靠提示条）。
- **AI 月度预算**（美元，按 UTC 自然月，0 = 不限）：80% 提醒；100% 时 AI 暂停——自动流程不再调用模型，会话标记需人工并在时间线注明一次；手动草稿/翻译/摘要/改写返回 402 `ai_budget_reached`；知识库改用关键词检索。下月自动恢复，或调高预算立即恢复。
- **回复翻译**：回复框「译成顾客语言」，用快模型把客服写的内容译成会话语言（AI 分类时识别），客服确认后发送；原文保存在消息里（`originalText`），时间线可查看。
- **AI 质量报表**（报表 → AI 质量）：按意图统计草稿原样采纳/修改/丢弃/转人工；A 档意图在 ≥20 条审核过的草稿且原样采纳率 ≥90% 时标为「可开启」自动回复——扩大 A 档的依据。「知识缺口」列出 AI 检索知识库无果或缺依据转人工的问题（相似问题合并计数），一键写知识条目。
- **IMAP 首轮**：首轮取最近 3 天（最多 2000 封）后游标推到邮箱最高 UID，窗口外的旧信即使 UID 更大也不会在后续轮询中导入；邮箱重建（UIDVALIDITY 变化）按首轮处理。

## 测试

- `pnpm test`：API 端到端测试（真实 MariaDB，外部服务为进程内替身）。
- `pnpm e2e`：浏览器测试（Playwright），对一个以 `CHATHOUND_FAKE_EXTERNAL=1` 启动的实例运行：登录、收件箱回复与备注、快捷键、系统健康提示条、widget 收发与评分。CI 每次推送都跑；本地可加 `PW_CHANNEL=chrome` 使用已安装的 Chrome。

## 店铺权限（v1.6）

- 设置 → 客服：为客服选择「负责的店铺」，留空 = 全部店铺（已有用户默认如此）。超级管理员始终可见全部。
- 限定店铺的客服（及其创建的 API 令牌）只能看到这些店铺的会话、消息、顾客、订单、知识库、快捷回复（含全店通用的）、自动化、渠道、店铺连接、AI 设置与运行记录、报表、导入、系统健康问题与实时推送；访问其他店铺的资源一律 404。实现集中在 `auth/access.service.ts`。
- 指派与自动分配只会给能访问该店铺的客服。
- 限定店铺的管理员不能创建店铺、不能创建不限店铺的客服、不能授予自己没有的店铺、不能修改范围超出自己的用户。

## 附件对象存储（v1.6）

- 设置 `S3_BUCKET` 等环境变量后，新附件写入 S3 兼容存储（AWS S3、Cloudflare R2、阿里云 OSS、MinIO 等），数据库中键为 `s3:<key>`；未设置则仍存于数据卷。
- 切换无需迁移：旧的本地附件照常读取。导入上传的临时文件始终在本地。
- 自带最小 SigV4 客户端（`common/s3.ts`，无 SDK 依赖），签名已对照 AWS 文档示例校验。下载经 API 鉴权后转发，不暴露预签名链接。
- 清理孤儿上传、顾客数据删除时同步删除存储中的对象。

## 原生 Claude 接入（v1.6）

- 设置 → AI：主模型 / 快速模型可选「Claude API」或「OpenAI 兼容」。选 Claude 时默认 `https://api.anthropic.com`，模型可选 `claude-opus-5-5`（默认）、`claude-sonnet-5-5`、`claude-haiku-5-5`（快速模型默认），自动填入官方价格用于成本估算；也可手填其他模型 ID。
- 实现：`ai/anthropic.ts`，使用官方 `@anthropic-ai/sdk`，经 `external.fetch` 发出（测试可替换）。系统提示放顶层；工具结果以 `tool_result` 回传；Claude 返回的内容块（含 thinking 块）在工具循环中原样回放；启用自动提示缓存；不发送 temperature（新模型已不接受）；`max_tokens` 至少 16000（thinking 计入其中，只按实际产生计费）。
- 支持的新模型（Opus 5.5、Sonnet 5.5 等）启用服务端拒答回退（`fallbacks: "default"`）：若安全分类器拒答，同一次调用内自动改由回退模型作答。
- Claude 没有向量接口：知识库向量模型仍需 OpenAI 兼容接口，或留空使用关键词检索。

## widget 退换货申请（v1.6）

- widget 底部「申请退货或换货」：访客填写订单号、下单邮箱、商品、原因（尺码不合适/破损/与描述不符/发错/不想要/其他）、退款或换货、补充说明，可附最多 5 张照片。
- 提交后成为访客的一条结构化消息（AI 与客服照常处理），会话打上 `return-request` 标签；系统按已同步订单核对订单号与邮箱，结果（匹配 / 邮箱不符 / 未找到）以内部备注只给客服看。访客仍是匿名的，看不到任何订单数据。
- 审批与退款始终由人工完成。渠道设置 `returnRequests: false` 可关闭此入口。
- 「从我的订单中选择」需要已验证的访客身份，目前 widget 没有这一机制，暂未提供。

## Prometheus 指标（v1.6）

- `GET /metrics`（Prometheus 文本格式，不带 `/v1` 前缀）。在「设置 → API 令牌」创建仅含 `metrics.read` 权限的令牌，抓取时带 `Authorization: Bearer chk_…`。限定店铺的账号不可读（指标覆盖全部店铺）。
- 抓取时从数据库计算：`chathound_jobs{status}`、`chathound_jobs_due`、`chathound_jobs_oldest_due_seconds`（积压）、`chathound_jobs_failed_24h`、`chathound_conversations{status}`、`chathound_conversations_unassigned`、`chathound_health_issues{severity}`、`chathound_info{version}`。
- 进程内累计（重启归零）：`chathound_ai_requests_total{kind,purpose,outcome}`、`chathound_ai_request_duration_seconds`（直方图）、`chathound_email_sent_total{outcome}`、`chathound_jobs_processed_total{type,outcome}`、`chathound_sse_connections{kind}`。
- 示例告警：`chathound_jobs_oldest_due_seconds > 300`（任务处理卡住）、`increase(chathound_email_sent_total{outcome="failed"}[1h]) > 0`、`rate(chathound_ai_requests_total{outcome="error"}[10m]) > 0.1`。

```yaml
scrape_configs:
  - job_name: chathound
    metrics_path: /metrics
    authorization: { credentials: chk_xxx }
    static_configs: [{ targets: ['chathound:3000'] }]
```

## 团队（v1.7）

- 设置 → 团队（需 `users.manage`）：名称、描述、成员、是否自动分配。所有能看收件箱的人都能看到团队列表。
- 会话可交给团队（会话头部、批量操作、自动化动作 `assignTeam`）。交给开启了自动分配的团队且无人负责时，在团队在线成员中按「负载少优先、最久未分配优先」挑人（同样遵守店铺权限与回复权限），即使店铺级自动分配关闭。
- 收件箱侧栏：「我的团队」与各团队文件夹（显示未处理数）；列表接口 `teamId=<id>|mine|none`。
- 团队报表可按团队筛选，并给出按团队的新建/解决数。删除团队时会话保留、不再属于团队。

## 自定义视图（v1.7）

- 收件箱搜索框旁「筛选」：优先级、意图、AI 档位、SLA 超时（列表接口新增 `priority`、`intent`、`aiTier`、`slaOverdue`）。
- 「保存为视图」把当前筛选（状态、指派、团队、标签、需人工、上述筛选、搜索词）存为命名视图，显示在侧栏「视图」并带实时计数。个人视图只有自己可见；管理员（`users.manage`）可共享给所有人，共享视图也只有管理员能改删。
- 接口：`GET/POST /v1/views`、`PATCH/DELETE /v1/views/:id`；筛选条件白名单校验，看不到的店铺计数为空。

## 通知中心（v1.7）

- 控制台左侧铃铛与未读数：被 @、被他人（或自动化）指派、我负责的会话有顾客新回复（同一会话未读时合并为一条并刷新）、我负责（或无人负责时我所在团队）的会话 SLA 超时。
- 点击跳转会话并标为已读；打开会话即把该会话的通知标为已读；可「全部标为已读」。经收件箱实时推送刷新，另每分钟轮询一次。
- 只通知能访问该店铺的在职客服；API 令牌不能读通知。已读 30 天、全部 90 天后由每日维护清理。
- 接口：`GET /v1/notifications`、`GET /v1/notifications/unread-count`、`POST /v1/notifications/:id/read`、`POST /v1/notifications/read-all`（可带 `conversationId`）。邮件通知仍按个人资料里的开关发送。

## 命令面板与快速上手（v1.7）

- ⌘K / Ctrl K（或左侧搜索按钮）打开命令面板：输入 2 个字以上即搜会话（编号、主题、顾客、消息全文）、顾客、知识库文章，按权限与店铺范围过滤；也可执行跳转、设为离开/在线、切换主题等命令；方向键选择、回车打开。接口 `GET /v1/search?q=`。
- 顾客页、知识库页支持 `?open=<id>` 直接打开；收件箱支持 `?folder=mine|unassigned|all`。
- 管理员（`stores.manage`）左侧显示「快速上手」清单（创建店铺、添加渠道、连接店铺、配置 AI、知识库文章、邀请成员、快捷回复或规则、第一个会话），状态由 `GET /v1/onboarding?storeId=` 实时计算，全部完成或手动隐藏后消失。

## 多实例与可用性（v1.8）

- `ROLE`：`all`（默认，单进程全包）、`web`（只处理 HTTP，不跑后台任务）、`worker`（后台任务与定时任务）。旧的 `WORKER_ENABLED=false` 仍可用。
- 多实例时实时事件经数据库中转（`EVENT_RELAY=db`，`ROLE` 不是 `all` 时默认开启）：每个实例把自己产生的事件写入 `event_relay`，每 0.5 秒拉取其他实例的事件，只推给本机的实时连接（控制台、挂件）；通知、webhook、SLA、CSAT 等副作用只在产生事件的实例执行一次。记录保留 5 分钟。任务队列本就用 `FOR UPDATE SKIP LOCKED`，可多 worker 并行。
- 示例：一个 `ROLE=worker` 加若干 `ROLE=web` 副本，同一数据库与同一附件存储（多机时用 S3），负载均衡需支持长连接（SSE）。
- `/healthz`：存活（进程在、数据库可达）。`/readyz`：就绪（已迁移与初始化、未在停机、数据库可达），否则 503；镜像 HEALTHCHECK 用 `/readyz`。
- 启动时等待数据库最长 `DB_WAIT_SECONDS`（默认 60 秒）。收到 SIGTERM：先报未就绪，可选等待 `SHUTDOWN_GRACE_SECONDS`，结束实时连接（客户端自动重连到其他实例），停止领取任务并等进行中的任务完成，再关闭数据库连接。compose 设 `stop_grace_period: 30s`。
- docker-compose 现在把 `.env` 中的可选设置（S3、`WORKER_CONCURRENCY`、`TRUST_PROXY`、`ROLE` 等）传入容器；之前只传了少数几项。

## 数据保留（v1.8）

设置 → 数据保留（`users.manage`），每项可「永久保留」或限期，由每日维护执行并写一条 `retention.applied` 审计：
- 已解决的会话（至少 30 天）：按最后一条消息时间，连同消息、附件文件、AI 记录、标签、CSAT、通知一起删除；未处理/待回复/延后的不删。每天最多 5000 个，余下次日继续。
- AI 调用明细（至少 7 天）：清空上下文、工具调用、输入摘要、输出与引用，保留 token 与成本供报表。
- 审计日志（至少 90 天）。
接口：`PATCH /v1/settings { retention: { conversationsDays, aiDetailsDays, auditDays } }`，`null` 为永久。删除会话的逻辑与顾客「彻底删除」共用。

## 更换 SECRET_KEY（v1.8）

`SECRET_KEY` 只用于加密存储的凭据（模型 key、店铺连接凭据、邮箱密码、webhook 签名密钥、两步验证密钥），登录会话不受影响。更换步骤：停服务 → `.env` 改为新 key → `docker compose run --rm -e OLD_SECRET_KEY='<旧 key>' api node dist/cli.js rotate-secret-key`（可先加 `--dry-run`）→ 启动。在一个事务内完成；有任何值新旧 key 都打不开就整体不改；中断后可重跑（已是新 key 的会跳过）。

## 大数据量性能（v1.8）

`apps/api/test/bench.ts` 生成 N 个会话（每个 6 条消息）到独立库并测常用接口：`npx tsc -p tsconfig.json && BENCH_CONVERSATIONS=50000 node dist-test/test/bench.js`。5 万会话 / 30 万消息时发现并修复：
- 搜索：消息全文匹配原本作为大 OR 里的子查询逐行执行（>5 分钟），改为先用独立、有上限的查询求出匹配的会话与顾客 id；用户输入转为安全的布尔全文查询（含 `@` 的邮箱曾导致 500）；含中日韩文字时改用文本匹配（默认分词器不切分中文）。
- 列表：计数不再连接顾客/渠道/成员/团队表；最新消息预览只查本页会话；新增 `(store_id, last_message_at)`、`(customer_id, last_message_at)`、`messages(created_at, direction, kind)` 索引。
- 侧栏计数并发查询；控制台「加载更多」不再刷新侧栏，团队与视图计数最多 15 秒刷新一次。
- 团队报表的首次回复统计改为基于筛选后会话的关联查询，不再拼接大 id 列表。

## 运维

- 每小时清理：完成超过 30 天的后台任务与日志、过期会话与登录挑战、限流计数、上传后 24 小时未发送的附件。会话、消息、顾客、AiRun、审计日志不清理。
- 知识库向量按店铺缓存在内存，知识库有变化（条目数、索引时间、编辑时间）即失效。
- 镜像构建阶段在构建机原生架构运行（产物是纯 JS，无原生模块），arm64 镜像不再在模拟器里重新安装和编译；发布流程启用 GitHub Actions 构建缓存。

## 出站 Webhook

设置 → Webhook 配置地址与订阅事件：`conversation.created`、`conversation.status_changed`、`message.created`（仅顾客可见消息，不含内部备注）、`ai.auto_replied`、`ai.handoff`、`conversation.sla_breached`。每次投递为 JSON POST：

```
X-ChatHound-Timestamp: 1765440000
X-ChatHound-Signature: sha256=<hex HMAC-SHA256(签名密钥, "<timestamp>.<body>")>
```

网络错误、408/429、5xx 按退避重试（最多 6 次）；其他 4xx 不重试。签名密钥只在创建时显示一次。

## 测试数据库

API 测试的数据库用 `TEST_DB_*` 配置，库名必须含 `test`，每个测试文件开始时清空。

## 纪律（沿用 CatalogHound）

- 自有主键（ULID），外部 ID 进 `external_mappings`；审计追加写；凭证 AES-256-GCM 加密存储，界面只显示掩码。
- 订单数据只读：客服台不改订单，只给店铺后台深链。
- AI 输出必留痕：每条 AI 参与的消息带 `ai_run_id`。
- 顾客身份合并保守：宁可分开，不可错并；人工合并有审计。
