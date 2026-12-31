# Deadline

Deadline 是一款在浏览器中运行的 3D 光墙竞技游戏。驾驶摩托车用尾流封路，同时避开对手和自己留下的光墙。支持单人 AI 对战和 2–8 人联机，可自由混战或组队。

[在线游玩](https://sites.b-f.fun/deadline/) · [使用与部署指南](docs/guide.md) · [性能测试记录](docs/validation.md)

## 项目架构

游戏以 [src/main.ts](src/main.ts) 为入口。[TypeScript 客户端](src/client/) 负责输入、音频和网络同步，通过 Babylon.js 渲染场景，优先使用 WebGPU，兼容 WebGL 2。

三种模式共用 [对战模拟核心](src/shared/)，以 240 Hz 运行车辆物理、碰撞检测和胜负判定。AI 也遵循同一套驾驶规则。

| 模式 | 模拟运行位置 | 通信方式 |
| --- | --- | --- |
| 单人游戏 | [本机 Web Worker](src/client/solo.worker.ts) | 浏览器内传递输入和比赛状态 |
| 玩家直连 | [房主浏览器的 Web Worker](src/client/room.worker.ts) | Cloudflare Worker 交换连接信息，比赛数据经 WebRTC 直传 |
| 独立服务器 | [Node.js 服务](server/index.mjs) | 玩家通过 WebSocket 连接服务器 |

[默认参数](src/config/defaults.ts)、[地图数据](src/shared/arenas/)和[美术资源清单](public/art/manifest.json) 分开管理。

## 本地构建

使用 Node.js 24 和 pnpm 11.25.0，在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm run build
```

构建会先执行 TypeScript 类型检查，再由 Vite 将网页、游戏资源和离线缓存脚本输出到 `dist/`。

- `pnpm run dev` 启动本地开发页面，可直接测试单人游戏。
- `pnpm test` 运行自动化测试。
- `pnpm run server` 启动独立联机服务，无需先构建网页。本机开发时可连接 `ws://127.0.0.1:8787/ws`。

## 生产部署

推送到 GitHub 的 `main` 分支后，Cloudflare Workers Builds 自动执行 `npm run build` 和 `npx wrangler deploy`，按 [wrangler.jsonc](wrangler.jsonc) 发布网页及 [P2P 信令服务](cloudflare/worker.mjs)。独立服务器可通过 [Docker Compose 部署](docs/guide.md#部署独立服务器)。
