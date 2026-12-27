# 星脉监控（PulseNode）

简洁现代的实时服务器监控面板，支持实时采集 **CPU、内存、硬盘、网络流量、在线状态**，以及 **中国电信 / 中国联通 / 中国移动** 三网延迟、抖动与丢包历史曲线。内置深色/浅色双主题、手机端底部导航适配与完整 **PWA** 安装支持。

## 核心特性

- **多节点三列卡片墙**：打开即看所有 VPS 的在线状态、运行时长、CPU 迷你趋势线、内存/硬盘占用、实时流量与三网质量，支持搜索、筛选与列表视图切换。
- **单机详情与历史曲线**：点击任意节点卡片进入详情页，支持 `10分钟` / `1小时` / `6小时` / `24小时` 曲线窗口及三网即时探测。
- **零外部数据库**：节点配置、三网探测目标、历史曲线与管理员凭证自动持久化到 `./data/` 目录。
- **远端 VPS 一键接入**：创建节点后自动生成带独立 Bearer Token 的 Linux Bash 上报脚本，无需安装复杂代理。
- **可选轻量管理员鉴权**：支持环境变量 `ADMIN_USER` / `ADMIN_PASSWORD`，也支持首次打开网页时在界面初始化管理员密码；可选择开启公开只读展示（`PUBLIC_READ=true`）或全站需登录访问（`PUBLIC_READ=false`）。

## 一键部署到 Cloudflare Workers（免服务器 / 零外部数据库）

推送到你自己的 GitHub 仓库后，把下面链接中的仓库地址替换为你的公开仓库 URL，别人点击即可一键部署到 Cloudflare 免费版（自动构建前端并启用 Durable Object SQLite 存储）：

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/YOUR_USERNAME/YOUR_REPO)

也可以在本地命令行直接部署：

```bash
npm install
npx wrangler deploy
```

> 说明：Cloudflare Workers 运行在边缘网络，不包含“当前主机”本地采集节点。部署完成后，打开分配的 `*.workers.dev` 域名（首次访问设置管理员密码，或在 Cloudflare 控制台 Secrets 中配置 `ADMIN_PASSWORD` / `PUBLIC_READ`），然后在面板点击 **「添加节点」** 并把生成的 Bash 脚本命令放到你的 Linux VPS 上运行，即可实时上报并查看全部指标与三网延迟曲线。

## 使用 Docker Compose 部署（适合自有 VPS）

```bash
git clone <你的仓库地址>
cd <仓库目录>
cp .env.example .env
# 按需编辑 .env 中的 APP_URL、ADMIN_USER、ADMIN_PASSWORD、PUBLIC_READ
docker compose up -d --build
```

启动后访问 `http://<服务器IP>:3000`。监控数据与配置会持久化在 `./data` 目录中。

## 环境变量说明

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | Docker/Node 服务监听端口 |
| `APP_URL` | 自动读取请求来源 | 对外访问地址，用于生成远端节点上报脚本中的回传 URL |
| `ADMIN_USER` | `admin` | 管理员用户名 |
| `ADMIN_PASSWORD` | 空 | 管理员密码；留空时首次访问可在页面中初始化设置并加密保存，设置环境变量后优先以环境变量为准 |
| `PUBLIC_READ` | `true` | `true` 允许未登录只读查看面板；`false` 查看和全部操作均需登录 |

> Docker 模式如需在公网域名下使用 HTTPS 与 PWA 安装，建议在前面配置 Nginx、Caddy 或 Cloudflare Tunnel 反向代理（注意对 `/api/stream` 关闭缓冲以保证 SSE 实时推送正常）。

## 本地开发运行

```bash
npm install
npm run dev
```

生产构建与启动：

```bash
npm run build
NODE_ENV=production npm start
```

## 接入其他 Linux VPS

1. 登录面板后点击右上角 **「添加节点」**，填写名称、地域和服务商。
2. 复制生成的一键上报命令（或点击下载 `.sh` 脚本文件），在目标 Linux 服务器运行。
3. 节点上报接口 `/api/nodes/:id/metrics` 默认校验每节点独立的 Bearer Token，几秒后面板即可实时读取数据与曲线。
