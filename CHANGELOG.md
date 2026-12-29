# 更新日志（CHANGELOG）

## 未发布 / 最新同步

### 新增
- **只读 MCP 接口（`POST /api/mcp`）**：Cloudflare Workers 与 Docker/Node 后端共用 `shared/mcp.ts`，兼容 Streamable HTTP（JSON-RPC 2.0），提供 4 个只读工具：
  - `list_nodes`：节点列表、在线状态、资源占用与三网延迟摘要
  - `get_node_metrics`：单机最新实时指标与三网延迟/抖动/丢包详情
  - `get_node_history`：历史均值/峰值统计与下采样曲线点
  - `get_alerts_summary`：离线、高负载、高延迟与丢包异常诊断
- **独立 `MCP_TOKEN` 鉴权**：支持通过环境变量 / Cloudflare Secret 设置 `MCP_TOKEN`（与管理员密码完全分离），调用时携带 `Authorization: Bearer <MCP_TOKEN>`；私有读模式下未配置令牌也会拦截未授权请求。
- **Cloudflare Workers 一键部署支持**：新增 `wrangler.jsonc` 与 `cloudflare/worker.ts`，使用 Workers 静态资源 + 免费版 Durable Object SQLite 自动持久化，无需额外创建数据库。
- **Docker 自部署与轻量管理员鉴权**：新增 `Dockerfile`、`docker-compose.yml`、`README.md` 与管理员登录/首次初始化/改密/`PUBLIC_READ` 模式，支持公开只读或全站需登录访问。

### 修复与优化
- **大幅降低 Durable Objects 写入与读取额度消耗（目标 `< 10,000 rows_written/天`）**：
  - 将 `cloudflare/worker.ts` 历史采样写入改为单层（`ar`）**60 秒节流**（每节点每分钟最多 `INSERT OR IGNORE` 1 条），实时状态与近 10 分钟趋势线优先缓存在 DO 内存中供面板和 MCP 零读库展示；
  - 去掉冗余二级索引 `idx_samples_lookup`（启动时自动 `DROP INDEX IF EXISTS`），避免每次插入/删除翻倍写入，复用主键 `(node_id, tier, ts)` 完成范围清理与倒序扫描；
  - 移除每次上报时触发的 `DELETE`、`UPDATE samples` 与高频 `nodes` upsert，改为 **DO Alarm 每小时批量执行一次**按时间截止清理（`DELETE FROM samples WHERE node_id = ? AND tier = ? AND ts < ?`）并低频 checkpoint 节点状态；
  - 兼容积压补写（`body.samples`）：丢弃过期/未来异常点，仅保留最新状态与当前未写入的单个分钟桶；
  - 将生成脚本（`cloudflare/worker.ts`、`server.ts`、`src/components/AddNodeModal.tsx`）默认上报间隔统一调整为 `INTERVAL=60`，并将节点离线判定阈值放宽至 `180s`（3 分钟）。
- **修复 Durable Object `rows_read` 额度耗尽问题**：将 `cloudflare/worker.ts` 中 `samples` 表清理逻辑由 `DELETE ... WHERE ts NOT IN (SELECT ts ... ORDER BY ts DESC LIMIT n)` 改为按时间截止清理 `DELETE FROM samples WHERE node_id = ? AND tier = ? AND ts < ?`（`hr` 保留 15 分钟、`ar` 保留 25 小时）。
- **加固 MCP 历史查询读取开销**：Cloudflare Worker 端历史查询（面板与 MCP 共用）增加 `ORDER BY ts DESC LIMIT` 行数上限（`10m`: 15、`1h`: 60、`6h`: 360、`24h`: 720）及短期内存缓存（15 秒～2 分钟），防止频繁调用消耗 `rows_read` 额度。
- **补全 Docker 构建依赖**：在 `Dockerfile` 的构建与运行阶段均加入 `shared/` 目录拷贝。
- **保留原有图标资源**：未修改或覆盖 `public/favicon.ico`、`public/icon.svg` 及 PWA 图标文件。
- **文档更新**：同步补充 `MCP_TOKEN` 说明到 `.env.example`、`docker-compose.yml` 与 `README.md`。
