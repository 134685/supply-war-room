# AI 网关（本地轻量代理）

给看板的大模型层加一层网关：**真实厂商 Key 只放在网关里，页面只拿虚拟 Key**。
虚拟 Key 绑定 `project / env / role`，并带模型白名单、每日额度、每分钟速率；每次调用写一条审计日志。

## 为什么是自建而不是 One API / LiteLLM

两者都是成熟方案，但都面向**多人团队**：LiteLLM 的 virtual key、日额度、按 key 预算存在 **Postgres** 里，One API 需要 **MySQL + Docker**。本项目是离线双击运行的单机演示，多维护一个数据库是净负担。

本机实测：`pip install "litellm[proxy]"` 依赖树解析在本机网络下十余分钟未完成（已放弃），进一步说明引入它对这个项目的性价比不高。

所以这里用一个约 300 行、**零第三方依赖**（Python 标准库）的网关实现同样的三件事，关机即停，不需要数据库：

| 能力 | 实现位置 |
|---|---|
| 谁在调用（虚拟 Key + project/env/role） | `keys.json` |
| 是否合规（模型白名单 / 日额度 / 每分钟速率） | `gateway.py` 的 `do_POST` 前半段 |
| 花了多少（每次调用的模型、延迟、字符数、token） | `audit/YYYY-MM-DD.jsonl` + `GET /gateway/usage` |
| 真实 Key 不外泄 | `gateway.config.json` 的 `upstreams`（读 `config/ai_upstream_key.txt`） |
| 浏览器跨域（`file://` 的 Origin 是 `null`） | 所有响应带 `Access-Control-Allow-Origin: *` + OPTIONS 预检 |

## 一分钟上手

**A. 先自测（不需要任何厂商 Key）**：双击 `selftest.cmd`，会开两个窗口（假上游 4010、网关 4000）。

**B. 接真实模型**：把厂商 Key 单独存成 `..\config\ai_upstream_key.txt`（单行），改 `gateway.config.json` 里 `board-ai` 的 `base_url` 与 `upstream_model`，双击 `start-gateway.cmd`。

**C. 页面里填**：点右下球 → 标题栏 ⚙ →

| 字段 | 自测 | 真实模型 |
|---|---|---|
| 接口地址 | `http://127.0.0.1:4000/v1` | 同左 |
| 模型名 | `board-ai-mock` | `board-ai` |
| API Key | `sk-board-demo` | `sk-board-demo` |

勾选「启用大模型增强」→ 保存 → 测试连接。徽标从「规则版」变「大模型」即走网关。

## 改策略

`keys.json` 一个对象就是一个虚拟 Key：

```json
{ "key": "sk-board-demo", "project": "supply-chain-board", "env": "local", "role": "presenter",
  "models": ["board-ai"], "daily_limit": 200, "rpm_limit": 20, "enabled": true }
```

- `daily_limit` / `rpm_limit` 写 `0` 表示不限；超限返回 **429**（`Retry-After: 60`）
- 模型不在 `models` 里返回 **403**；Key 不存在或缺失返回 **401**
- 改完重启网关生效（`keys.json` 只在启动时读）

## 看用量 / 审计

```powershell
# 各 Key 今日用量（需管理 Key，见 gateway.config.json 的 admin_key）
Invoke-RestMethod http://127.0.0.1:4000/gateway/usage -Headers @{Authorization="Bearer sk-board-admin-2026"}

# 原始审计（每行一条调用）
Get-Content .\audit\2026-12-10.jsonl -Tail 5
```

审计字段：`ts / key_id / project / env / role / model / status / latency_ms / prompt_bytes / usage / note`。
`key_id` 是虚拟 Key 的哈希前缀，日志里不出现明文 Key。

## 实测记录（2026-12-10，本机）

| 用例 | 结果 |
|---|---|
| 正确 Key + 白名单内模型 | 200，返回上游正文 |
| 无 Key / 错误 Key | 401 `invalid_api_key` |
| 白名单外的模型 | 403 `model_not_allowed` |
| 日额度 2 次用完 | 第 3 次 429「今日额度已用完（2/2）」 |
| 每分钟 2 次用完 | 第 3 次 429「触发速率上限（2/2 次/分钟）」 |
| 预检 OPTIONS（Origin: null） | 204，`ACAO=*`，`ACAH=Authorization, Content-Type` |
| 页面端到端 | ⚙ 保存后徽标「大模型」，问答由网关转发返回 |
| 页面用错误 Key | 网关 401 → 页面自动回落规则版，徽标「规则兜底」，回答仍是正确规则答案 |
| 审计 | 15 条，含 200/401/403/429 与延迟、token |

## 局限（写清楚，别指望它没有）

1. 只监听 `127.0.0.1`，**没有 HTTPS、没有登录**，不要对外暴露或映射到公网。
2. 额度按**请求次数**，不按 token 金额；要精确成本需读审计里的 `usage` 自己汇总。
3. `keys.json` 里是明文虚拟 Key（本身不是厂商凭证，泄露只影响本机额度）。
4. 日额度重启后从当天审计回填；每分钟速率窗口在内存，重启清零。
5. 没有多上游负载均衡/失败重试（LiteLLM 有；本项目的回退策略是页面回落规则版）。
6. 审计文件按天追加、不会自动清理，长期跑需自己归档。
