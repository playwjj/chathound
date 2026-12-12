<p align="center"><img src="docs/assets/chathound-icon.png" alt="ChatHound" width="120" /></p>

# ChatHound

**自托管的电商 AI 客服台。** 统一收件箱（邮件 + 网站 widget）、每个会话旁边的订单上下文、AI 回复走*你自己的*模型 key——顾客数据不出你的服务器。

> 状态：v1.8.0。策划见 [docs/plan.md](docs/plan.md)，实现说明见 [docs/architecture.md](docs/architecture.md)。

[English](README.md)

## 为什么做

客服 SaaS 的 AI 按「解决量」收费，顾客数据全在厂商云上。ChatHound 是为店铺做的自托管替代：

- **数据不出门。** 会话、顾客、订单快照都在你自己的服务器；发给模型厂商的只有生成回复必需的上下文，可审计、可关闭。
- **BYOK AI。** 自带 key（原生接入 Claude API，或任何 OpenAI 兼容接口：OpenAI、网关、Workers AI、本地 Ollama）。不按解决量收费，每条会话的 token 用量与估算成本可见。
- **电商原生。** 打开会话就看到顾客订单、物流与历史。AI 回答查订单/查物流/政策问题时调工具读真实数据——查不到就转人工，绝不编。

## AI 三档护栏（写死在代码里，不只是提示词）

| 档 | 场景 | 行为 |
|---|---|---|
| A 自动答 | 查订单状态、查物流、退换/运费政策 | AI 调工具读真实数据后回复；无法核实 → 转人工 |
| B 草拟 | 商品咨询、尺码建议 | AI 起草，客服一键发送 |
| C 只草拟 | 退款、折扣、承诺、投诉 | AI 只能起草，人工必须确认；系统层面禁止自动发送 |

每次 AI 动作都留审计（所用上下文、工具调用、token、成本、最终处置）。

## 功能

- 统一收件箱：邮件（IMAP 或入站 webhook）+ 网站挂件、指派、团队、标签、可 @ 的内部备注、快捷回复、批量操作、全文搜索
- 自定义视图、⌘K 命令面板、站内通知中心、键盘快捷键、快速上手清单
- 顾客侧边栏：资料、订单、物流、历史会话；挂件内查订单、提交退换货申请
- Shopify / WooCommerce 订单同步（只读快照）、历史会话导入、CatalogHound 商品目录
- 知识库（政策、FAQ、商品目录）+ RAG 检索
- 意图分类、三档 AI 回复、用量与成本仪表盘及预算
- 自动化规则、营业时间、SLA、自动分配（店铺或团队）、webhook、API 令牌
- CSAT 满意度调查、团队与 AI 报表；按店铺限定客服权限、两步验证、审计日志
- 中英双语 UI、深色模式、单 Docker 镜像 + compose、S3 兼容附件存储、Prometheus 指标

路线图见 [docs/roadmap.md](docs/roadmap.md)，最初策划见 [docs/plan.md](docs/plan.md)。

## 快速开始

```bash
mkdir chathound && cd chathound
curl -fsSLo docker-compose.yml https://github.com/playwjj/chathound/releases/latest/download/docker-compose.yml
curl -fsSLo .env https://github.com/playwjj/chathound/releases/latest/download/env.example
# 编辑 .env：改掉所有密码，SECRET_KEY 换成 openssl rand -base64 48 的输出
docker compose up -d
```

## 开发

pnpm monorepo：`apps/api`（NestJS）、`apps/web`（Vue 3）、`apps/widget`（可嵌入聊天 widget）。MariaDB。

```bash
pnpm install
pnpm dev
```

## 许可证

MIT © 2026 playwjj
