<p align="center"><img src="docs/assets/chathound-icon.png" alt="ChatHound" width="120" /></p>

<h1 align="center">ChatHound</h1>

<p align="center"><strong>自托管的电商 AI 客服台。</strong><br/>
统一收件箱（邮件 + 网站 widget）、每个会话旁边的订单上下文、AI 回复走<em>你自己的</em>模型 key——顾客数据不出你的服务器。</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/playwjj/chathound" alt="License: MIT" /></a>
  <a href="https://github.com/playwjj/chathound/releases"><img src="https://img.shields.io/github/v/release/playwjj/chathound" alt="Latest release" /></a>
  <a href="https://hub.docker.com/r/passport888/chathound"><img src="https://img.shields.io/docker/pulls/passport888/chathound" alt="Docker pulls" /></a>
  <a href="https://hub.docker.com/r/passport888/chathound"><img src="https://img.shields.io/docker/v/passport888/chathound?label=docker" alt="Docker image version" /></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="docs/plan.md">策划</a> · <a href="docs/architecture.md">架构</a> · <a href="docs/roadmap.md">路线图</a> · <a href="CHANGELOG.zh-CN.md">更新日志</a></p>

![ChatHound 会话界面](docs/assets/screenshot-conversation.png)

| 收件箱 | AI 设置（BYOK） |
|---|---|
| ![收件箱](docs/assets/screenshot-inbox.png) | ![AI 设置](docs/assets/screenshot-ai-settings.png) |
| **报表** | **知识库** |
| ![报表](docs/assets/screenshot-reports.png) | ![知识库](docs/assets/screenshot-knowledge.png) |

**在线演示（只读）：** [https://3051-agqxkyrqos36ylvwptoptfgzqe.instabox.tech](https://3051-agqxkyrqos36ylvwptoptfgzqe.instabox.tech) —— 用 `demo` / `demo1234` 登录随便看，修改已禁用。自己部署演示站同样只需 `DEMO_MODE=1`。

## 为什么做

客服 SaaS 的 AI 按「解决量」收费，顾客数据全在厂商云上。ChatHound 是为店铺做的自托管替代：

- **首次配置向导** — 首次打开引导连接店铺、邮箱、AI 和知识库，每步可跳过；设置 → 渠道里有 SPF/DKIM/DMARC 送达自检和发测试邮件。
- **数据不出门。** 会话、顾客、订单快照都在你自己的服务器；发给模型厂商的只有生成回复必需的上下文，可审计、可关闭。
- **BYOK AI。** 自带 key（原生接入 Claude API，或任何 OpenAI 兼容接口：OpenAI、网关、Workers AI、本地 Ollama）。不按解决量收费，每条会话的 token 用量与估算成本可见。
- **电商原生。** 打开会话就看到顾客订单、物流与历史。AI 回答查订单/查物流/政策问题时调工具读真实数据——查不到就转人工，绝不编。

## AI 三档护栏（写死在代码里，不只是提示词）

| 档 | 场景 | 行为 |
|---|---|---|
| A 自动答 | 查订单状态、查物流、退换/运费政策 | AI 调工具读真实数据后回复；无法核实 → 转人工 |
| B 草拟 | 商品咨询、尺码建议 | AI 起草，客服一键发送 |
| C 只草拟 | 退款、折扣、承诺、投诉 | AI 只能起草，人工必须确认；系统层面禁止自动发送 |

每次 AI 动作都留审计（所用上下文、工具调用、token、成本、最终处置）。A 档意图可以按店铺关掉；档位边界本身不可配置——这正是护栏的意义。**设置 → AI 信任中心**用大白话列出三档、当前开关、最近 30 天 AI 做了什么（自动发送/草稿/转人工），以及每条最近自动回复的来源和会话链接。

## 功能

- **统一收件箱** — 邮件（IMAP 轮询或入站 webhook）+ 网站 widget、指派、团队、标签、可 @ 的内部备注、快捷回复、批量操作、全文搜索
- **客服控制台** — Copilot 面板（订单与物流提醒、重复联系/低分/SLA 提示、推荐快捷回复与文章）、自定义视图、⌘K 命令面板、站内通知中心与推送通知、会话参与者与「关注中」文件夹、键盘快捷键、快速上手清单、在线状态与自动分配
- **顾客侧边栏** — 资料、订单、物流链接（店铺只给单号时自动识别承运商）和实时物流状态（17TRACK / AfterShip，自带 key）、自定义属性、历史会话；widget 内查订单、签名验证访客身份、提交退换货申请
- **店铺连接** — Shopify / WooCommerce 订单同步（只读快照）、CatalogHound 商品目录、QuoteHound 报价单
- **知识库与帮助中心** — 政策、FAQ、商品目录 + RAG 检索（向量不可用时关键词兜底）；文章可发布到公开帮助中心 `/help/<地址>`，widget 在发起对话前先推荐（按语言），统计浏览、投票、免去的对话与无结果搜索，并可用 AI 为其起草文章
- **AI** — 意图分类、三档回复与草稿、改写/翻译/摘要、用量与成本仪表盘及预算
- **运营** — 自动化规则（含按订单金额分流）、营业时间、SLA 与超时自动升级、CSAT 满意度调查、实时看板、团队与 AI 报表
- **历史导入** — MBOX、通用 CSV/JSON，以及 Help Scout / Gorgias 导出：自动识别其报表与分析 CSV 列名，API JSON（Help Scout threads、Gorgias messages，含内部备注）可导入完整对话历史。注意两家 UI 导出的 CSV 不含消息正文（Gorgias 分析导出含公开消息文本）；导出文件不含附件本体，文件名会记在消息里。导入不触发 AI/自动化/邮件，重复导入自动跳过已有消息
- **平台** — 中英双语 UI、深色模式、按店铺限定客服权限、两步验证、审计日志、webhook、API 令牌、S3 兼容附件存储、Prometheus 指标、单 Docker 镜像 + compose

## 快速开始

需要一台装了 Docker 的服务器，三步：

```bash
mkdir chathound && cd chathound
curl -fsSLo docker-compose.yml https://github.com/playwjj/chathound/releases/latest/download/docker-compose.yml
curl -fsSLo .env https://github.com/playwjj/chathound/releases/latest/download/env.example
# 编辑 .env：改掉所有密码，SECRET_KEY 换成 openssl rand -base64 48 的输出
docker compose up -d
```

然后打开 `http://你的服务器:3000`，用 .env 里的管理员账号登录，跟着快速上手清单走：建店铺、接邮件/widget、填 AI key、把政策导入知识库。

对外开放前先套 HTTPS（任意反向代理），并相应设置 `PUBLIC_URL` 与 `COOKIE_SECURE=true`。

## 配置

### AI（BYOK）

设置 → AI。三个模型槽位，每个都有连接测试：

- **主模型** — 草稿与自动回复。原生 Claude API，或任何 OpenAI 兼容接口。
- **快模型**（可选） — 分类与翻译，可指向更便宜/更快的模型。
- **向量模型**（可选） — 知识库语义检索；不配则降级关键词检索，界面会明说。

密钥加密存储、保存后不再显示。填上各模型 token 单价即可看成本估算与预算提醒。

### 邮件

设置 → 渠道。两条入、一路出：

- **入站：** IMAP 轮询邮箱，或转发到渠道的入站 webhook。
- **出站：** 你自己的 SMTP 或事务邮件服务（如 Resend）。发信域名要在服务商处验证 DKIM/SPF——送达率归你自己，这是设计取舍。

### 店铺连接

设置 → 店铺连接。全部只读，ChatHound 永远不写你的店铺。

- **Shopify** — 自定义应用 access token，或 Client ID + Client secret 自动换取续期。需要 `read_orders`；缺 `read_customers` 时订单仍同步（按邮箱匹配顾客）并显示黄色警告。
- **WooCommerce** — REST API 的 consumer key/secret。
- **CatalogHound** — 最小权限 API 令牌；商品进入知识库，顾客问库存/到货时 AI 通过 CatalogHound **实时查库存与预计到货**（带引用、不猜测；未连接时诚实降级）。
- **物流状态**（可选）— 你自己的 17TRACK 或 AfterShip API key。只发送运单号和承运商名称；结果缓存一小时，用于侧栏和 AI 的订单回答。
- **QuoteHound**（1.1 或更高版本）— 填它的地址和 `CHATHOUND_TOKEN`。客服能看到邮箱已验证的顾客最近的报价单（单号、状态、金额、有效期），实时读取、不保存。QuoteHound 会得知有过一次会话（邮箱、编号、渠道、开始时间和链接），不含主题和内容。AI 看不到报价单。

### 帮助中心

设置 → 帮助中心：选一个地址（`/help/<地址>`）并开启，再在知识库文章上勾选 **发布到帮助中心**。页面是服务端渲染的纯 HTML（可搜索、无脚本，带 `sitemap.xml`、canonical 链接和 Article 结构化数据）；widget 会推荐同样的文章。给文章设置语言即出现语言切换。想放在店铺自己的域名下，把 `/help/` 反向代理到 ChatHound 即可，也可以直接链接。

### 网站 widget

建一个 widget 渠道，把它给的代码片段贴到主题 `</body>` 前：

```html
<script src="https://your-chathound.example.com/widget/widget.js" data-channel="wg_..." async></script>
```

渠道页有一键安装页签：**Shopify**（Custom liquid / 应用嵌入代码段，无需装应用）和 **WooCommerce**（单文件插件在 [`integrations/woocommerce/`](integrations/woocommerce/)——上传、启用，在 设置 → ChatHound 粘贴 ChatHound 地址与渠道 key）。

**按页面的欢迎语**：在渠道设置里添加"路径包含"/"路径开头是"规则，例如在商品页换一句欢迎语；第一条命中的规则生效。

**推送通知**（个人资料 → 推送通知）需要控制台走 HTTPS。只发送会话编号，且只发往浏览器推送服务。

**已验证访客**：在渠道的「身份验证」页签生成密钥。店铺页面对已登录顾客签名：`identifierHash = HMAC-SHA256(密钥, "<小写邮箱>:<过期时间>")`，在代码片段之前设置 `window.ChatHoundSettings = { identity: { email, expires, identifierHash } }`（页签里有现成的 Shopify Liquid 版本；WooCommerce 插件粘贴密钥后自动完成）。签名正确的访客视为已验证顾客，其他情况一律是未验证声明。

## 升级与备份

```bash
docker compose pull && docker compose up -d
```

启动时自动跑迁移。[`scripts/backup.sh`](scripts/backup.sh)（每个 release 也附带）备份 compose 安装的数据库与附件——排进定时任务，并至少验证一次恢复。

## 常见问题

**数据存在哪？**
你的服务器上：MariaDB 存结构化数据，附件存本地磁盘（或 S3 兼容存储）。对外请求只有你配置的模型接口、店铺 API 和邮件服务商。

**需要公网域名吗？**
控制台在内网/VPN 里就能用。widget 和邮件入站 webhook 需要公网 HTTPS；IMAP 轮询不需要。

**AI 费用怎么算？**
你的模型服务商收多少就是多少，ChatHound 不收解决量费。每条会话的 token 用量与估算成本都有记录，可设预算提醒。

**AI 会自己给顾客退款吗？**
不会。退款、折扣、承诺属于 C 档：AI 只能草拟，人工必须确认发送。代码层面强制，不只是提示词。

**支持哪些语言？**
控制台中英双语；AI 回复跟随顾客的语言。

## 开发

pnpm monorepo：`apps/api`（NestJS）、`apps/web`（Vue 3）、`apps/widget`（可嵌入聊天 widget）。MariaDB。

```bash
pnpm install
pnpm dev
```

## 许可证

MIT © 2026 playwjj
