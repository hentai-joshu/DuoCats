# DuoCats · 个人版 0.4.3 本地试用版

在「设置 → 习惯 → 性能模式」选择节能、均衡（默认）或高画质。展开「查看实时帧率」可分别查看两只宠物的绘制频率。下方链接仍指向已发布的 v0.4.2。

**[Windows x64 免安装版](https://github.com/hentai-joshu/DuoCats/releases/download/v0.4.3/DuoCats-Windows-x64.exe)** · **[Apple Silicon Mac 版](https://github.com/hentai-joshu/DuoCats/releases/download/v0.4.3/DuoCats-macOS-arm64.zip)** · [发布说明与校验值](https://github.com/hentai-joshu/DuoCats/releases/tag/v0.4.3)

先退出旧版。Windows 需要 WebView2 Runtime，下载后直接运行。Mac 解压后打开应用。设置中的性能模式提供节能、均衡和高画质三档，实时帧率面板只显示本机渲染状态。Windows 程序未签名，Mac 采用本地签名且未经 Apple 公证，请核实下载来源和校验值。建议两端同时升级。

右键桌宠或打开菜单栏图标，进入「设置 → 配对」。将 12 位配对码私下发给对方，由对方输入并按界面提示确认。两端保持运行，可在连接诊断中查看直连或中继状态。

本版本仅供非商业使用。上游新增部分遵循 [PolyForm Noncommercial 1.0.0](src/upstream-license.txt)，原核心版保留 [MIT 许可](LICENSE)。

Required Notice: Copyright (c) 2026-2027 AT SCIENCE LAB / Atong18 (DuoCats) — Noncommercial Use Only (https://github.com/Atong18/DuoCats).

「设置 → 外观 → 狗狗」新增金毛、腊肠犬和比格犬。三种垂耳犬使用各自的身体、花色和耳朵参数。双方使用 0.4.2 才能看到相同的新品种和手绘。旧个人版收到不认识的品种会保留之前显示的外观。

哈士奇和萨摩耶各自使用独立体型范围、耳形、口鼻和尾姿。原存档和联机字段保持兼容。旧犬类手绘可能因体型变化需要微调。

从[个人版 v0.3.4](https://github.com/hentai-joshu/DuoCats/releases/tag/v0.3.4) 分支开发，选择性整合 [Atong18/DuoCats v0.2.0](https://github.com/Atong18/DuoCats/commit/a804744b2c7970449eee32ebdc72cb5e8c9653d6) 的功能。仅供非商业使用。未接入上游自动升级渠道。

「设置 → 配对 → 连接诊断」显示连接路径、往返延迟和待发纸条数。复制诊断不会附带配对码。Mac 连按三次右 Option 可切换常驻、工作和隐藏模式，在「习惯」中可关闭工作模式下的打字避让。

「设置 → 外观 → 绘制花色」可编辑宠物。保存后同步外观，指针样式和预设名称留在本机。超过 256 点的猫咪手绘要求双方都使用个人版 v0.3.4 或更高版本。超过 10 万点时只同步基础外观。新犬类和双人足球建议双方均使用个人版 v0.4.2。

## [历史版本 v0.2.0 双端客户端](https://github.com/hentai-joshu/DuoCats/releases/tag/v0.2.0)

以下下载说明适用于 v0.2.0，该版本不包含手绘功能。

- Windows x64 下载 `DuoCats-Windows-x64.exe`，双击运行。需要 WebView2 Runtime。程序未购买代码签名证书。
- Apple Silicon Mac 下载 `DuoCats-macOS-arm64.zip`，解压后打开 DuoCats。采用本地签名，未经 Apple 公证。请核对来源和 SHA256SUMS.txt。若系统提示无法验证开发者，可在确认来源后通过系统设置的隐私与安全性允许此次打开。
- Windows 右键小猫进入设置，Mac 点击菜单栏小猫进入配对。一方私下发送 12 位配对码，另一方输入，按界面提示完成配对。切勿公开配对码。两人都需要打开应用，允许使用中继。
- 双端新增断线重试、按配对对象隔离的待发队列和纸条回执。最多暂存 8 条，双方重新在线后发送。回执代表客户端接收，无法确认对方是否阅读。断开配对或换码会清除待发队列。旧版未绑定对象的纸条不会自动补发。
- Mac 通过菜单栏隐藏或退出，不支持 Windows 全局键盘快捷键、打字避让和窗口边缘交互。升级前请退出旧版。

## 构建与测试

安装 Rust stable、Node.js 24 和对应平台的 Tauri 2 构建依赖。在项目根目录运行以下命令，或手动触发 Actions 的 Desktop packages。Mac 打包可在构建后运行 `bash scripts/package-macos.sh out`。

```sh
node --test tests/*.test.cjs
cargo test --manifest-path app/Cargo.toml --locked --release --features custom-protocol -- --test-threads=1
cargo build --manifest-path app/Cargo.toml --locked --release --features custom-protocol
```

旧版兼容测试样本来自上游提交 `49a051f` 的 `src/net.js`。下方保留上游原版介绍，其中的下载和版本信息仅适用于上游 Windows 版。

---

# DuoCats · 双猫核心版 (`v0.1.0`)

**两只小猫，两个指针，同一张温暖桌面。**

[English README](README.en.md) · [安全与隐私说明](SECURITY.md) · [更新日志](CHANGELOG.md) · [GitHub Pages 介绍页](docs/index.html)

![DuoCats 双猫宣传横幅](assets/promo-banner.png)

DuoCats 是一款轻量级开源桌面双人互动小猫应用。两只画风极简的小猫（黑猫 **mo** 与大橘 **nuo**）会安静待在透明穿透的 Windows 桌面上，跟着各自指针轻跑、打盹、贴贴，并在打字或全屏工作时自动让位。通过 **12 位配对码** 与 **Iroh 1.7.0 端到端加密 P2P**，无需自建服务器即可点对点直连；同时自带零依赖本地网页沙盒，打开浏览器就能体验。

> **关于演示视频的范围说明**  
> 仓库中的 [`docs/assets/demo.mp4`](docs/assets/demo.mp4)（以及 GitHub Pages 介绍页）展示了完整版桌面实机体验预览，其中包含了部分**未打包进轻量开源核心版 `v0.1.0` 的扩展构想**（例如更多猫狗品种与皮肤、毛线球踢球、小鱼干、快捷聊天抽屉、以及出于安全考量被主动移除的远程光标拖拽）。开源核心版刻意保持精简、透明且易于审计，具体边界见下方对照表。

---

## 核心版 `v0.1.0` 功能范围

### 已包含

- **透明穿透桌面层（Windows）**：基于 Tauri v2 构建的无边框、无阴影、透明鼠标穿透窗口，支持置顶自恢复、多屏漫游开关与系统托盘控制。
- **三档专注模式（`3× Right Alt`）**：连按三次右 Alt（或从托盘/设置）循环切换 **常驻**、**工作**（连续打字或全屏应用时自动避让并穿透点击）、**隐藏**。
- **零服务器 Iroh P2P 端到端直连**：12 位配对码、200,000 轮 SHA-256 身份派生、连接绑定证明握手、首次配对锁定与陌生设备手动审批、真实物理网卡绕过代理/VPN 直连探测（`way.rs`），支持中继回退与 `DUO_RELAY` 自定义中继。
- **两只经典小猫**：黑猫（`mo`）与大橘（`nuo`），可在设置面板中随时切换与互换；支持跟随指针、轻点拍爪、滚轮翻滚、摇晃贴贴、发呆/打盹/伸懒腰，以及直接抚摸/拎起对方的小猫。
- **三件经典手作玩具**：
  - **红线拔河（`rope`）**：两人同时拉住同一根红线互相拽。
  - **纸团纸条（`paper`）**：写一句短纸条（最多 60 字），揉成纸团扔过去拆开看。
  - **小毯子（`cloth`）**：给对方留一条小毯子，等 TA 回来时仍在桌面上。
- **按住左键推窗口**：按住左键拖动窗口时，小猫跑到窗口后面那条边，两爪顶着边框跟着往前推；换方向它就绕到另一边。拖的不是窗口时，两爪顶在鼠标的位置往前推。推着碰到对方，会把对方往前顶。工作模式下小猫不会因此变大。
- **手绘右键气泡菜单与离线陪练**：右键点击小猫弹出手绘风格菜单（红线 / 纸团 / 毯子 / 设置）；可设定对方小猫位置（跟着鼠标 / 右下角 / 不动）；断网或单人时可由离线 AI 小猫（`src/partner.js`）陪你玩。
- **零依赖本地网页沙盒（`server.mjs`）**：无需安装 npm 依赖，纯 Node.js 启动本地静态服务与 WebSocket 转发，默认仅监听 `127.0.0.1`。

### 刻意未包含（仅见于视频预览）

- 远程拖拽对方鼠标（`SetCursorPos` 自动化已从核心版彻底移除）。
- 更多猫狗品种/换肤、毛线球踢球计分、小鱼干、中键蓄力扑击。
- 快捷聊天抽屉与 `2× Right Ctrl` 聊天热键。

---

## 隐私与安全设计摘要

详细威胁模型与数据流说明请查阅 [SECURITY.md](SECURITY.md)。

- **零截图 · 零录屏**：不读取屏幕像素、窗口标题或剪贴板。
- **零键盘内容记录**：Windows 低级钩子仅用于检测 `3× Right Alt` 连击与打字节奏时间戳（用于工作模式自动避让），从不读取、保存或发送具体按键字符。
- **零远程控制鼠标**：`SetCursorPos` 与光标拖拽逻辑已从 Rust 与前端彻底剥离。
- **强认证 P2P 配对**：200,000 轮 SHA-256 慢哈希派生端点身份；握手证明绑定当前 TLS 密钥材料并采用常量时间比较；首个通过验证的设备会被锁定，其余尝试均须手动放行。
- **严格 WebView 与前端边界**：严格 CSP、限制导航域至 `tauri.localhost`、接收消息字段与范围校验、无动态 `innerHTML` 注入点、接收重组与发送队列均有容量上限。
- **本地网页沙盒默认回环**：`server.mjs` 默认仅绑定 `127.0.0.1`，仅在显式传入 `--lan` 或 `HOST=0.0.0.0` 时开放局域网监听；`/info` 限制本机/同源访问。

---

## 快速开始

### 1. Windows 核心版（`DuoCats.exe`）

1. 从本仓库 **Releases** 页面下载 `DuoCats-core-win64.exe`（若系统提示缺少组件，请先安装微软官方 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)）。
2. 双击启动，系统托盘会出现小猫图标，桌面角落会出现一只小黑猫或大橘。
3. **12 位配对码直连**：
   - 右键点击小猫 → **设置** → **配对**。
   - 一方复制自己的 12 位配对码发给对方；另一方粘贴到输入框并点击 **连上**。
   - 如需在同一台电脑上模拟两人，可加参数启动第二份实例：`DuoCats-core-win64.exe --new`。
4. **自定义中继（可选）**：如需指定自建 Iroh 中继节点，启动前设置环境变量 `DUO_RELAY`：

```powershell
$env:DUO_RELAY = "https://your-relay.example.com"
.\DuoCats-core-win64.exe
```

### 2. 本地网页沙盒（零依赖）

需要 Node.js 18+，无需 `npm install`：

```bash
node server.mjs
```

- 默认仅绑定 `http://127.0.0.1:5270`，打开两个浏览器标签页即可体验互动。
- 指定其他端口：`node server.mjs 5280`
- 在可信家庭局域网内共享（请勿直接暴露至公网）：

```bash
node server.mjs --lan
```

（也可使用环境变量 `HOST=0.0.0.0 node server.mjs`。）

### 3. 从源码构建（Rust / Tauri v2）

构建环境要求：Rust 1.92+（Windows MSVC 工具链）、WebView2。

```bash
cd app
cargo test
cargo build --release --features custom-protocol
```

构建产物位于 `app/target/release/duo-cats.exe`。  
如果希望生成不含本机构建路径字符串的发布二进制，可在构建前通过 `RUSTFLAGS` 配置路径重映射（`--remap-path-prefix`）。

---

## 常用操作与快捷键

| 操作 | 效果 |
|---|---|
| `3× Right Alt` | 循环切换专注模式：**常驻** → **工作** → **隐藏** |
| 右键点击小猫 | 打开手绘气泡菜单（红线 / 纸团 / 毯子 / 设置） |
| 左键点击 / 滚轮 / 快速晃动 | 轻拍爪爪、翻滚爬高、晃晕贴贴 |
| 按住左键拖动 | 两爪顶着往前推：拖窗口时顶着窗口边框，其他时候顶在鼠标处 |
| 拖放/轻抚对方小猫 | 直接拎起或摸摸对方的小猫 |
| 设置 → 对方小猫位置 | 在 **跟着鼠标** / **右下角** / **不动** 间切换 |

---

## 在线介绍页与部署

仓库包含双语静态介绍页（`docs/`，无第三方 CDN 或追踪脚本），并附带 GitHub Pages 自动部署工作流 [`.github/workflows/pages.yml`](.github/workflows/pages.yml)。在仓库 **Settings → Pages** 中将 Source 设为 **GitHub Actions** 即可自动发布。

---

## 目录结构

```text
DuoCats/
├── app/                   # Tauri v2 + Rust 桌面端（透明窗口、Iroh P2P、物理网卡探测）
├── src/                   # 前端渲染、姿态物理、玩具、离线陪练与本地依赖
├── assets/                # README 宣传横幅（1280×640）
├── docs/                  # GitHub Pages 双语静态介绍页与元数据已清除的演示视频
├── .github/workflows/     # GitHub Pages 部署工作流
├── index.html             # 网页沙盒与桌面端共用入口
├── server.mjs             # 零依赖本地 HTTP + WebSocket 沙盒服务
├── SECURITY.md            # 威胁模型与漏洞反馈说明
├── CHANGELOG.md           # 版本更新记录
└── LICENSE                # 历史版本 MIT 许可证
```

---

## 许可证与致谢

Required Notice: Copyright (c) 2026-2027 AT SCIENCE LAB / Atong18 (DuoCats) — Noncommercial Use Only (https://github.com/Atong18/DuoCats).

历史版本 v0.1.0 和 PR #1、#2 的贡献保留 [MIT 许可](LICENSE)。本次引入的上游 v0.2.0 新增代码遵循 [PolyForm Noncommercial License 1.0.0](src/upstream-license.txt)，完整条款及第三方署名随应用提供。

感谢以下开源项目与公共领域资源：

- [Iroh](https://iroh.computer/) — 端到端加密 QUIC P2P 传输与中继网络
- [Tauri v2](https://tauri.app/) — 轻量跨平台桌面应用框架
- [anime.js](https://animejs.com/)（MIT）— 流畅动画曲线
- [perfect-freehand](https://github.com/steveruizok/perfect-freehand)（MIT）— 手绘风格笔触轮廓
- [ZCOOL KuaiLe / 站酷快乐体](https://github.com/googlefonts/zcool-kuaile)（SIL OFL-1.1）— 可爱中文显示字体
- [Freesound](https://freesound.org/)（CC0）— 公共领域猫咪叫声采样（详见 `src/calls/SOURCES.md`）
- 演示视频背景音乐：Kevin MacLeod — *Fluffing a Duck*、*Carefree*（CC BY 4.0）
