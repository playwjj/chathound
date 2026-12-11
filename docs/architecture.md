# 架构说明

> 随开发推进补充。总体策划见 [plan.md](plan.md)。

## 组成

单 Docker 镜像内含三部分：API（NestJS）、管理台静态文件（Vue 3 构建产物）、后台 Worker（同步 / AI 生成 / 邮件发送等 job）。数据库 MariaDB，不进镜像。

```
顾客 ── 邮件转发 / 网站 widget ──▶ ChatHound (API + Worker) ──▶ MariaDB
客服 ── 管理台 (Vue 3) ──────────▶        │
                                          ├─▶ Shopify / WooCommerce API（订单快照同步，只读）
                                          ├─▶ 模型接口（BYOK，OpenAI 兼容）
                                          └─▶ 商家 SMTP（出站邮件）
```

## 纪律（沿用 CatalogHound）

- 自有主键，外部 ID 进映射表；审计追加写；凭证 AES-256-GCM 加密存储。
- 订单数据只读：客服台不改订单。
- AI 输出必留痕：每条 AI 参与的消息可追溯到 AiRun。
- 顾客身份合并保守：宁可分开，不可错并。
