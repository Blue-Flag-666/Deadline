# Deadline

在浏览器中驾驶光轮摩托，用尾流封住对手的路线，同时避开自己留下的光墙。支持单人 AI 对战和 2–8 人联机，可自由混战或组队。三座竞技场分别侧重高速截击、绕障包夹和曲面腾空。

**[在线游玩](https://sites.b-f.fun/deadline/)** · [架构介绍](#架构介绍) · [快速构建](#快速构建) · [开发文档](#开发文档) · [操作](#操作) · [部署独立服务器](#部署独立服务器)

## 架构介绍

[网页入口](index.html) 加载 [src/main.ts](src/main.ts)。浏览器负责采集输入、显示界面、播放音频，并用 Babylon.js 渲染赛场。车辆运动、AI、碰撞和回合结算由同一套 [TypeScript 模拟核心](src/shared/simulation.ts) 计算。三种模式的区别在于谁运行模拟、如何传递输入和比赛状态。

| 模式 | 谁计算比赛结果 | 数据如何传输 |
| --- | --- | --- |
| 单人游戏 | 本机的 [单机 Worker](src/client/solo.worker.ts) | 页面与 Worker 在浏览器内交换消息，可离线游玩 |
| 玩家直连（P2P） | 房主浏览器的 [房间 Worker](src/client/room.worker.ts) | [Cloudflare Worker](cloudflare/worker.mjs) 交换连接信息，比赛数据通过 WebRTC 在房主与客机之间直传 |
| 独立服务器 | [Node.js 服务](server/index.mjs) | 所有浏览器通过 WebSocket 连接同一台服务器 |

模拟以 **240 Hz** 固定步长推进，远端玩家的状态发送目标为 **60 Hz**。渲染帧率独立调节。客户端给输入附加序号，先预测本车运动，收到权威状态后按 `ack` 丢弃已确认的输入并校正车位。其他车辆在相邻快照间插值。初次加入和重连会同步完整状态，长光墙分批传送，正常比赛只传增量。

| 目录 | 职责 |
| --- | --- |
| [src/client/](src/client/) | 浏览器端渲染、音频、输入、界面、网络连接和 Worker 入口 |
| [src/shared/](src/shared/) | 单机、房主和独立服务器共用的对战逻辑、地图校验、房间管理和通信协议 |
| [src/config/](src/config/) | 规则默认值、数值范围、车辆参数、画质和默认键位 |
| [public/](public/) | 随网页发布的模型、音频、字体、图标和应用清单 |
| [cloudflare/](cloudflare/) | 网页资源路由和基于 Durable Objects 的 P2P 信令服务 |
| [server/](server/) | 独立联机服务、Docker 镜像及 Caddy 反向代理 |
| [scripts/](scripts/) · [test/](test/) | 模型生成、浏览器检查和自动化测试 |

## 快速构建

准备 [Node.js 24](.node-version) 和 [pnpm 12.31.0](package.json)。已有仓库时，从安装依赖这一步开始。

```sh
git clone https://github.com/Blue-Flag-666/Deadline.git
cd Deadline
pnpm install --frozen-lockfile
pnpm run build
```

构建先执行 `tsc --noEmit`，再由 [Vite](vite.config.ts) 输出网页、静态资源、离线缓存脚本 `sw.js` 和版本信息 `version.json` 到 `dist/`。仓库已包含正式模型，日常构建无需重新生成。

| 想做什么 | 在仓库根目录运行 | 打开或连接 |
| --- | --- | --- |
| 边改边看，测试单人游戏 | `pnpm run dev` | 打开终端打印的本机地址，默认仅监听 `127.0.0.1` |
| 联调独立服务器 | 另开终端运行 `pnpm run server` | 在本地开发页面选「多人联机 → 独立服务器」，填写 `ws://127.0.0.1:8787/ws` |
| 验证 P2P、部署路径和离线缓存 | 构建后运行 `pnpm exec wrangler dev --local --ip 127.0.0.1 --port 8846` | 打开 [本地 Worker 预览](http://127.0.0.1:8846/deadline/) |

开发页面只运行 Vite。P2P 需要 Worker 提供信令，离线缓存需要生产构建。独立服务器可单独启动，无需构建网页。

## 开发文档

[对战规则](#对战规则) · [地图与技能](#地图与技能) · [替换美术](#替换美术) · [操作](#操作) · [画面与音频](#画面与音频) · [联机与房间](#联机与房间) · [功能测试](#功能测试) · [网页部署与更新](#网页部署与更新) · [部署独立服务器](#部署独立服务器)

### 对战规则

修改默认值从 [defaults.ts](src/config/defaults.ts) 开始。单人配置和联机大厅都通过 `readRules` 读取赛前设置。单人模式会记住上次的地图、AI 和规则，验证新默认值时可先点「恢复默认」。

| 修改目标 | 对应代码 |
| --- | --- |
| 生命、局数、缩圈等赛前选项 | `DEFAULT_RULES`、`RULE_LIMITS` 和 [大厅表单](src/client/templates.ts) |
| 车辆转向、坡道、腾空和碰撞 | `PHYSICS` 和 [physics.ts](src/shared/physics.ts) |
| 八挡变速箱、转速和换挡响应 | `POWERTRAIN` 和 [powertrain.ts](src/shared/powertrain.ts) |
| 光墙判定、复活、技能刷新和胜负 | [simulation.ts](src/shared/simulation.ts) 中的 `Match` |
| AI 难度、路线预测和技能决策 | [bots.ts](src/shared/bots.ts) 中的 `BotDrivers` |

默认每人 **3 条命**，比赛打满 **3 局**，尾流保留 **5 秒**，关闭队友伤害。生命和局数可设为 1–999 的整数，尾流可设为 0.5–600 秒，低速淘汰线可设为 1–150 km/h。

| 默认时间线 | 状态变化 |
| --- | --- |
| 起步 | 倒计时期间静止。起步保护至少 1 秒，默认 2 秒。保护期内不生成光墙，也不会撞光墙出局 |
| 开赛 45 秒 | 第一阶段开始，30 秒内线性收缩到地图的 `target` 半径。普通出圈宽限为 5 秒，回圈清零 |
| 开赛 65 秒 | 显示突然死亡预告。最后 5 秒改为中央倒计时，每秒提示一次 |
| 开赛 75 秒 | 第一阶段结束，立即进入突然死亡。等待复活的车手立即返场，剩余生命清零，再死亡就淘汰。出圈宽限为 0.5 秒，不显示读秒 |
| 开赛 95 秒 | 停留 20 秒后开始第二阶段，以 2 m/s 继续收缩。半径归零后全场都在圈外 |

<details>
<summary>驾驶、光墙、AI 和回合结算</summary>

- 松开油门会自然滑行，开启自动加速后刹车优先。保护结束后，地面车速低于默认的 25 km/h 会自毁。重撞墙面可能弹起，直接碰撞不计击杀。腾空时可调整车头朝向，转向不会改变空中的速度方向。
- 光墙沿车尾轨迹生成，保留产生时的车身姿态。车身完全高于墙顶或低于墙底均可通过。自己的光墙始终危险，关闭队友伤害时队友的光墙半透明且可穿过。车手死亡后，其光墙立即清除。
- 三档 AI 共用玩家的驾驶规则，会比较多组转向、油门和刹车输入。入门以避险为主，标准会预判附近对手的路线，专家会主动寻找截击机会并为出弯留出空间。全白期间，入门容易慌乱打方向，标准沿原弯道逐步回正，专家根据中闪前的记忆推演路线。
- 默认在死亡 5 秒后重生。同一模拟步内先处理所有淘汰，再统计仍有车手存活或等待复活的队伍。只剩一队时该队获胜，全部淘汰则平局。每局结束后保留 7.5 秒，幸存者可自由驾驶，其他人继续观战。整场按胜局数排名，同分并列。
- 在比赛菜单选「重新开始」可重开本局，包括判胜后的 7.5 秒。单人立即重开，联机由房主确认。撤销本局成绩，保留之前各局的成绩和原有比赛设置。

</details>

### 地图与技能

从 [子午环](src/shared/arenas/meridian.json)、[回路港](src/shared/arenas/relay.json) 或 [天穹环](src/shared/arenas/bowl.json) 复制一份 JSON，修改地图标识和几何数据，再在 [maps.ts](src/shared/maps.ts) 中导入并加入 `ARENAS`。所有内置地图都经过 `validateArena` 校验。地图版本为 `1`，距离用米，`yaw` 用弧度。

| 字段 | 用途与约束 |
| --- | --- |
| `id`、`name`、`description`、`visual` | 地图标识、显示名称、简介和资源清单键 |
| `half`、`center`、`ring`、`target` | 场地半边长、圈心、初始半径和第一阶段目标半径 |
| `spawns` | 至少 8 组 `{x, z, yaw}`，位于初始圈内并避开边缘、障碍和其他出生位 |
| `obstacles`、`ramps` | 通过 `{x, z, w, d, h}` 定义碰撞体。坡道另设 `direction` 为 `1` 或 `-1`，分别沿正、负 Z 方向上升 |
| `bowlFlat`、`bowlDepth` | 天穹环的中央平地半径和曲面深度。曲面地图的圈心在原点，`ring` 等于 `half`，障碍和坡道数组为空 |
| `pickupSpawns` | 可选。每个点含唯一的 `id`、三维 `position` 和物品池 `pool`。设为 `skills` 即生成技能球 |

技能类型和数值在 `SKILL_BALL`、`FLASH` 中定义。[输入协议](src/shared/protocol.ts) 用 `ability: "activate:<序号>"` 传递使用请求。[驾驶模拟](src/shared/physics.ts) 按序号去重，成功后写入 `skill.lastUse`。新增技能时，还要核对 [AI 决策](src/shared/bots.ts)、[场景效果](src/client/raceEffects.ts) 和 [声音提示](src/client/audio.ts)。

<details>
<summary>拾取条件、技能效果和闪光判定</summary>

从跳台起飞后碰到空中的技能球即可拾取。每人只能持有一个，原位置在 12 秒后随机刷新。按 F、手柄 X／□ 或触屏「技能」使用。

| 技能 | 触发条件 | 效果 |
| --- | --- | --- |
| 紫色双箭头 · 原地起跳 | 车轮着地 | 平地跃升约 4 米 |
| 金色双箭头 · 加速 | 车轮着地 | 立即增加 45 km/h，随后按正常阻力减速 |
| 浅蓝星芒 · 闪光弹 | 地面或空中 | 全场听到爆响，施放者免疫，队友也可能中闪 |

[闪光判定](src/client/flash.ts) 采用引爆瞬间的三维距离和当前镜头的可见性。200 米内能看到施放者，或两车中心相距不足 3.9 米时触发全屏闪光。其余车手在 50 米内只看到四角发亮、模糊，超过 200 米只听到爆响。

全白持续 2 秒，画面和耳鸣再用 1 秒淡出。全白时连续中闪取较晚的结束时间，淡出时再次中闪则重播完整 3 秒。四角效果不延长全白。中闪和淡出期间，驾驶与仪表照常工作，小地图只更新自己的位置、朝向和视野。其他车手、光墙、技能球和安全区保持中闪前的状态。

对强光敏感时，可在「设置 → 画质与音量 → 画面效果」开启「减弱闪光」，改用定格的浅色赛场画面。爆响受「碰撞与爆炸」音量控制，耳鸣受「比赛与技能提示」控制。

</details>

### 替换美术

编辑 [public/art/manifest.json](public/art/manifest.json)。[资源加载器](src/client/art.ts) 会把以 `/art/` 开头的路径解析到当前应用目录，兼容线上 `/deadline/` 路径。模型使用 GLB 格式，Y 轴向上，车头朝 +Z，尺寸以米计。

将自定义文件放进 [public/art/](public/art/)，再把对应字段合并到清单。以下文件名仅作示例，使用前需换成实际路径。

```json
{
  "version": 1,
  "bike": "/art/models/custom-bike.glb",
  "arenas": { "meridian": "/art/models/custom-deck.glb" },
  "explosion": { "sparks": 44, "sound": "/art/audio/impact.wav" }
}
```

**重新生成内置模型**时，在仓库根目录运行 `node scripts/make-models.mjs`。该操作会覆盖 `public/art/models/vector.glb` 和 `rider.glb`。自定义文件请另取名称。生成逻辑见 [车体和驾驶员](scripts/make-models.mjs) 与 [赛车服和手套](scripts/racing-suit.mjs)。

<details>
<summary>模型挂点、远景简化、地图外观与爆炸预设</summary>

| 对象 | 接入方式 |
| --- | --- |
| 车身 | 原点距平地 0.53 米。保留 `front_wheel`、`rear_wheel`、`camera_first` 和 `trail_origin`，尾流挂点与 `PHYSICS.trailAnchor` 一致。导出时注意 GLB 的左右手坐标转换 |
| 车灯和车把 | 名称含 `glow` 或 `accent` 的网格使用队伍发光色，`brake lens` 随刹车变亮。握把和 `grip_left`、`grip_right` 可放在 `steering_pivot` 下同步转向 |
| 驾驶员 | `driver` 指定模型，省略沿用内置模型，设为 `null` 则隐藏。两种视角共用一套模型，第一人称隐藏 `driver_head` 下的头盔和面罩，`driver_eye` 定义眼位 |
| 手臂 | `rider_forearm_left`、`rider_forearm_right` 以肘为原点，沿 +Z 延伸至长度 1。`rider_hand_left`、`rider_hand_right` 以掌心握点为原点，转向时对齐车把 |
| 远景 | 车模可提供 `bike_low`。车手同时提供 `driver_full` 和 `driver_low` 才会切换，远景模型应保留姿势和队伍光带 |
| 场地 | `theme` 控制配色。平面地图的 `arenas` 按 `visual` 键关联 GLB。`arena_deck` 替换地板，`arena_collision_visuals` 替换坡道和障碍外观。碰撞形状由地图 JSON 决定，改变几何后要同步修改数据 |
| 特效与声音 | `explosion` 控制火花、烟雾、时长、速度、冲击环、闪光、震动和声音，未指定颜色时火花使用队伍色。`engineAudio`、`explosion.sound` 留空时使用内置合成音 |

</details>

### 操作

桌面输入与触屏布局由 [input.ts](src/client/input.ts) 管理。菜单导航见 [menuPad.ts](src/client/menuPad.ts)，陀螺仪校准见 [gyro.ts](src/client/gyro.ts)。改键、画质和音量保存在当前设备。

| 动作 | 默认键鼠 | 默认手柄 |
| --- | --- | --- |
| 转向 | A / D 或 ← / → | 左摇杆 |
| 加速、刹车 | W / S 或 ↑ / ↓ | 右、左扳机 |
| 切换第一与第三人称 | V | Y / △ |
| 环视 | 点击赛场后移动鼠标 | 右摇杆 |
| 按住回头 | C | 按下右摇杆 |
| 使用技能 | F | X / □ |
| 比赛菜单 | Esc | 菜单键 |
| 查看战况 | 按住 Tab | 比赛菜单 → 战况 |
| 观战时切换车手 | 左右转向键或鼠标左右键 | 左摇杆、十字键左右、肩键或扳机 |

<details>
<summary>视角、观战、战况与移动设备</summary>

- 水平视野固定为 90°。第三人称绕车旋转，松开回头键恢复原视角。鼠标和右摇杆的灵敏度可分别调节。右摇杆松开后保持角度，灵敏度设为 0 可停用环视。改绑到驾驶或暂停的轴会退出视角控制。
- 按 Esc 释放鼠标并打开比赛菜单。单人游戏暂停，联机比赛继续。按住顶部车手栏或 Tab 也能查看战况，改绑后的 Tab 优先执行驾驶动作。击杀和生命按个人统计，胜局按队伍统计。
- 淘汰后镜头短暂停留，随后优先跟随队友，重生时自动返回。等待重生或生命耗尽时均可切换车手。按 LT／L2、LB／L1、十字键左或鼠标右键切到上一名，按 RT／R2、RB／R1、十字键右或鼠标左键切到下一名。也可点击车手名两侧的箭头。
- 小地图用箭头表示车头方向，菱形表示技能球，浅青色下箭头标记队友。高低差较大的光墙会变淡，接近安全区边缘时箭头指向圈心。观战时按当前车手的视角显示。
- 手机和平板横屏游玩，支持摇杆、拖动和陀螺仪。浏览器会尝试全屏并[锁定横屏](https://developer.mozilla.org/en-US/docs/Web/API/ScreenOrientation/lock)。若看到旋转提示，请关闭系统方向锁定后横放设备。
- 在 HTTPS 或 localhost 下打开「设置 → 触屏与陀螺仪」，横握设备，[允许访问传感器](https://developer.mozilla.org/en-US/docs/Web/API/DeviceOrientationEvent/requestPermission_static)后选择「校准当前握姿」。无权限或收不到数据时会恢复触控转向。
- 切到后台会静音并释放驾驶输入。单人游戏切后台、转回竖屏或丢失图形上下文时会暂停，联机继续。受支持的安全入口开赛后会请求保持亮屏，切回前台时重新申请，离开比赛后释放。可在比赛菜单中关闭或重试。

</details>

### 画面与音频

| 调整目标 | 代码入口 |
| --- | --- |
| 渲染后端、相机、赛场和模型 | [render.ts](src/client/render.ts) · [摄像机碰撞](src/client/cameraCollision.ts) · [光墙网格](src/client/trailMeshes.ts) |
| 动态分辨率、HDR 和屏幕检测 | [resolution.ts](src/client/resolution.ts) · [hdr.ts](src/client/hdr.ts) · [hdrTest.ts](src/client/hdrTest.ts) |
| 首页演示、菜单和回合结算 | [showcase.ts](src/client/showcase.ts) · [templates.ts](src/client/templates.ts) · [roundBanner.ts](src/client/roundBanner.ts) · [style.css](src/style.css) |
| 音效、背景音乐和自选音乐 | [audio.ts](src/client/audio.ts) · [music.ts](src/client/music.ts) · [onlineMusic.ts](src/client/onlineMusic.ts) |
| 片段编辑、分享和校验 | [musicSettings.ts](src/client/musicSettings.ts) · [musicShare.ts](src/client/musicShare.ts) · [soundtrack.ts](src/shared/soundtrack.ts) |

<details>
<summary>WebGPU、HDR 和动态分辨率</summary>

「设置 → 画质与音量」顶部显示渲染后端、画布模式和分辨率。默认优先使用 WebGPU，环境不支持或初始化失败时回退到 WebGL 2。也可手动选择「WebGL 2（兼容模式）」后刷新页面。

HDR 默认为自动。检测到 HDR 屏幕并确认 WebGPU 支持扩展亮度后，游戏用浮点画布显示光墙、赛车服、车灯和技能球的高光。HDR 配置失败时优先保留 WebGPU 并回退到 SDR。WebGL 2 使用 SDR。切换屏幕或修改 HDR 设置后刷新页面重新检测。

点击「检测 HDR」，以左侧灰色斜纹作参照。中间或右侧的斜纹若亮于白色背景，说明当前屏幕能显示额外高光。切换标准白和高光只影响检测画面。

触屏自动画质从 79% 渲染比例起步，根据帧时间和设备像素比调整，最高为 135%。降档后若帧时间没有改善，游戏会恢复原档。对比画质时可关闭动态分辨率，固定渲染比例。

</details>

<details>
<summary>原声、获胜片段和音乐分享</summary>

「设置 → 画质与音量」分别控制主音量、背景音乐、引擎与换挡、光墙、碰撞与爆炸、比赛与技能提示。内置音频位于 [public/art/audio/](public/art/audio/)。

- 大厅使用《Strings · Night Lobby》（130 BPM），比赛使用《Horse Rap · Overdrive》（131 BPM），突然死亡使用《Horse Rap · Redline》（140 BPM，32 小节循环）。每四小节有 60% 概率从 `fills.mp3` 叠加一段短句，避开突然死亡倒计时。
- 首次交互后大厅音乐用 2 秒渐入。开赛倒计时暂停音乐，起跑和重生时用 1.5 秒渐入。死亡时保留爆炸、光墙消失等音效。突然死亡倒计时归零时，内置配乐用 0.18 秒交叉淡化到 Redline。
- 进入「设置 → 音乐」会暂停游戏配乐。可粘贴音频直链或填入页面提供的链接模板。名称留空时自动识别，保存后仍可改名。背景歌单最多 10 首，按顺序循环，可调整顺序。死亡暂停，复活时从原进度继续。突然死亡阶段使用内置配乐。
- 获胜音乐最多 5 段，每段 0.1–7.5 秒。上方刻度控制试听进度，下方选框控制片段范围。起点和时长可按 0.1 秒微调，选框靠近播放头时会吸附。无法跳转的音源只能从开头截取。
- 结算时优先使用胜方回合 MVP 的有效片段，其次选择设有片段的存活队友，再按车手顺序回退。从选中车手的片段中随机抽取一段。平局或胜方无人设置时跳过。判胜后背景音乐用 1.5 秒淡出，获胜片段延迟 1 秒起播，最后 0.85 秒淡出，短片段最多用一半时长淡出。
- 背景歌单和获胜音乐可独立关闭。关闭背景歌单会恢复内置原声。关闭获胜音乐后，本机既不播放其他人的获胜片段，也不向房间提供自己的片段，仍可编辑、试听和分享。
- 「分享与导入」支持勾选已保存或正在编辑的音乐，复制分享码或链接。导入时可以逐项试听，所选内容追加到原列表。分享码只含直链、名称、时长和片段范围。请使用允许公开分享的 HTTPS 音源，避免在链接中放入私人凭证。
- 联机时背景歌单留在本机。房主或独立服务器接收候选获胜片段信息，判胜后只向全房发送抽中的片段信息。各客户端自行访问音源。支持跨域读取和 HTTP Range 的常规恒定码率 MP3、PCM WAV 可按需读取片段，其他音源由浏览器定位和缓冲。

</details>

### 联机与房间

[房间逻辑](src/shared/rooms.mjs) 负责座位、分队、开赛与重连。[network.ts](src/client/network.ts) 管理客户端连接，[wire.ts](src/shared/wire.ts) 处理输入和快照的编码、解码及光墙分批传输。修改联机字段时要同时检查 [协议类型](src/shared/protocol.ts) 和两端的实际消息处理。

两种联机模式的房间号均由 **6 位英文字母或数字**组成，忽略大小写，保留开头的零。可扫码、打开邀请链接或直接把链接粘贴到房间号输入框。每房最多 8 人，开启「多人组队」后可分队。客机断线后保留席位 30 秒，可在原标签页刷新重连。断线期间车辆按中性输入继续行驶，仍参与碰撞和淘汰判定。

#### 玩家直连

房间号随机生成。房主需保持页面在前台，退出后房间解散。首次加入和重连通过 `/deadline/api/signal/<房间号>` 交换连接信息。直连可能让双方获知彼此的公网 IP，请只邀请信任的玩家。

[连接协商](src/client/directPeer.ts) 先尝试局域网，跨网时优先 IPv6，随后加入 IPv4。首轮失败或 5 秒内未连接时，[浏览器房间](src/client/browser-room.ts) 会在原房间单独重试一次 IPv6。浏览器提供连接信息时，延迟旁会显示实际使用的 IP 协议。

当前未启用 TURN。若校园网、NAT 或防火墙阻止 WebRTC 直连，可改用双方都能访问的独立服务器。

#### 独立服务器联机

在「多人联机 → 独立服务器」填写服务器地址。创建房间时可指定号码，如 `001234`，留空则随机生成。同一服务器上重号会被拒绝。邀请链接包含服务器地址和房间号。房主退出后，其他在线玩家可以接管房间，比赛继续。

[地址解析](src/client/serverAddress.ts) 会给没有路径的地址补上 `/ws`。HTTP 开发页面可填写 `192.168.1.10:8787` 或 `[::1]:8787`。HTTPS 游戏页面要求使用证书受信任的 WSS 地址，如 `wss://game.example.com/ws`。

### 功能测试

```sh
pnpm test
pnpm test:browser
```

[自动化测试](test/) 覆盖比赛模拟、房间、摄像机、倒计时、音乐和模型。[浏览器脚本](scripts/browser-smoke.mjs) 默认使用本机 Chrome 访问**线上页面**，验证资源、离线重开、音乐分享和单人比赛。验证本地改动时，先按[快速构建](#快速构建)启动 Worker 预览，再在另一个 PowerShell 窗口运行以下命令。

```powershell
$env:DEADLINE_STATIC_TEST_URL = 'http://127.0.0.1:8846/deadline/'
pnpm test:browser
```

| 环境变量 | 作用 |
| --- | --- |
| `CHROME_PATH` | 指定 Chrome 或 Edge 可执行文件路径 |
| `DEADLINE_BROWSER_ROOM_TEST=1` | 切换到 P2P 双客户端测试，覆盖开房、驾驶、重连和房主退出 |
| `DEADLINE_GAME_SERVER` | 填写可访问的多房间服务器地址，测试独立服重连和房主交接 |
| `DEADLINE_BACKEND=webgl` | 指定 WebGL 兼容模式 |
| `DEADLINE_GPU=1` | 使用硬件渲染。配合 `DEADLINE_TEST_HDR=1` 模拟 HDR 显示能力，或设为 `reject` 验证 SDR 回退。实际高光效果仍需在 HDR 屏幕上检查 |

### 网页部署与更新

当前项目将 GitHub 的 `main` 分支关联到 Cloudflare Workers Builds。构建目录使用仓库根目录，构建命令为 `npm run build`，部署命令为 `npx wrangler deploy`，预览命令为 `npx wrangler preview`。

[wrangler.jsonc](wrangler.jsonc) 将 `sites.b-f.fun/deadline*` 路由到 [Worker](cloudflare/worker.mjs)，绑定静态资源目录 `dist/` 和房间信令对象 `ROOM_SIGNAL`。若更换部署路径，同时修改 Worker 中的 `base` 和信令路由。独立 Node.js 服务器需另行部署。

首页右下角的 BUILD 是当前网页的 Git 短哈希。[版本检查](src/client/updates.ts) 通过 `version.json` 比较线上版本，比赛进行时跳过检查。离线缓存保留当前和上一版资源，便于已打开的页面继续加载旧版脚本。

通过 HTTPS 或 localhost 首次打开生产构建，等「设置 → 画质与音量」显示「单机离线可用」后即可断网重开。支持安装的浏览器可将游戏添加到主屏幕，从图标打开会回到主菜单。

### 部署独立服务器

[Docker Compose](compose.yaml) 会启动 [Node.js 游戏服务](server/Dockerfile) 和 [Caddy 反向代理](server/Caddyfile)。在已安装 Docker Compose 的服务器上克隆仓库，将域名的 A 或 AAAA 记录指向该服务器，开放 TCP 80 和 443。游戏服务的 8787 端口留在容器网络内部。

在仓库根目录的 `.env` 中设置 `DOMAIN=game.example.com`，将示例域名替换为实际域名。按需添加其他配置。

| 变量 | 用途 |
| --- | --- |
| `ALLOWED_ORIGINS=https://sites.b-f.fun` | Compose 默认允许的网页来源。自建前端时填写协议、主机和非默认端口，不带路径。多个来源用英文逗号分隔 |
| `MAX_ROOMS=16` | 多房间模式的房间上限，默认 16 |
| `ROOM_CODE=001234` | 可选。固定单个房间号，首位通过「加入房间」进入的玩家成为房主。房间清空后可再次加入。房间号仅用于定位房间 |

```sh
docker compose up -d --build
curl https://game.example.com/health
```

[Caddy 自动申请和续期证书](https://caddyserver.com/docs/automatic-https)，首次启动可能需要等待。健康检查返回 `"ok":true` 后，在游戏中填写域名即可。排查问题用 `docker compose logs --tail=100`。更新时执行 `git pull --ff-only` 和 `docker compose up -d --build`。房间状态保存在内存中，重启服务会结束当前比赛。

**直接运行 Node.js** 时，安装依赖后执行 `pnpm run server`。通过进程环境变量传入上述房间参数。默认端口为 `8787`，未设置 `ALLOWED_ORIGINS` 时允许所有网页来源。留空 `HOST` 时优先使用双栈监听，也可指定 `HOST` 和 `PORT`。若由 Node.js 直接提供 WSS，同时设置 `TLS_CERT` 和 `TLS_KEY`，分别指向 PEM 证书链与私钥文件。
