<p align="center">
  <img src="docs/brand/capri.png" width="72" alt="Capri">
</p>
<h1 align="center">Capri FE</h1>
<p align="center">
  <strong>在电脑上发起任务，在手机上查看进度、审批命令、审阅代码。</strong>
</p>
<p align="center">
  <a href="https://agents.benins.cn/harness/">官网</a> ·
  <a href="https://github.com/AgentsHarness/capri-host/releases/latest">下载 Host</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#独立部署">独立部署</a> ·
  <a href="https://github.com/AgentsHarness/capri-fe/issues">反馈</a>
</p>

**Capri 是轻量级的多 Agent 远程协作平台。** FE 是它的浏览器端，支持 **Pi、Grok Build、Codex、DeepSeek Harness、Antigravity CLI 和 OpenCode V2**。同一套界面适配桌面和手机。Agent 在你选中的 Host 上读写文件、执行命令。

<p align="center">
  <img src="docs/screenshot.png" width="76%" alt="Grok 深色主题：按工作区排列的会话、子 Agent 进度和逐行代码差异">
  <img src="docs/codex-approval.webp" width="22%" alt="Codex 浅色主题：手机上查看、批准或拒绝测试命令">
  <br>
  <sub>左：Grok 主题 · 追踪子任务　｜　右：Codex 主题 · 手机审批。实际界面，示例数据。</sub>
</p>

## 快速开始

**只想使用 Capri？无需克隆这个仓库。** [Capri Host 发布包](https://github.com/AgentsHarness/capri-host/releases/latest) 已内置 FE。在项目所在的电脑上配置好 [Agent](https://github.com/AgentsHarness/capri-host/blob/main/docs/runtimes.md)，启动 Host，打开 <http://localhost:8765>。

1. **新建对话**，选择工作目录和 Agent。若希望并行修改同一仓库，首条消息前打开 Worktree 开关。
2. **跟进执行**，点开工具卡片看参数、输出和差异。遇到审批请求时，确认命令和工作目录后再决定是否允许。
3. **查看改动**，在 Git 面板对比暂存区和工作区，按文件或代码块暂存，再提交。手机上从顶部的「更多」菜单进入。

**Codex 和 Grok 也是两套界面主题**，都提供浅色和深色。切换主题不会更换会话使用的 Agent。桌面端点击调色板，手机端打开「更多 → 主题」。

<details>
<summary>更多截图：电脑上审阅 Git 差异，手机上查看测试结果</summary>

<p align="center">
  <img src="docs/codex-git.webp" width="76%" alt="Codex 深色主题：Git 面板中选择文件、查看补丁与暂存代码块">
  <img src="docs/grok-tests.png" width="22%" alt="Grok 深色主题：查看用例输出和四个测试通过的结果">
  <br>
  <sub>Codex 主题 · Git 审阅　｜　Grok 主题 · 测试结果</sub>
</p>

</details>

## 日常使用

| 场景 | 可以怎么做 |
| --- | --- |
| 同时跟进多个项目 | 按工作区整理会话，置顶常用目录，按标题、目录或末轮摘要查找任务。 |
| 并排操作多个会话 | 桌面顶栏点「分屏」，可开 2～4 屏，分别选择同一台或不同 Host 上的会话。退出时保留第一屏及其草稿。 |
| 在手机上快速切换会话 | 在「设置 → 通用 → 会话行为」开启「移动端实例悬浮按钮」。拖动调整位置，轻点添加或切换实例，含当前实例最多 4 个。各实例持续接收回复，切回时保留草稿和阅读位置。关闭悬浮按钮后，仍可从「更多操作 → 切换实例」管理已打开的多个实例。 |
| 跟进多台设备的任务 | 分屏时点「任务总览」，查看在线 Host 的待处理、已完成和运行中会话，点任务跳转。拖动手柄移动总览，双击手柄归位。 |
| Agent 还在工作 | 排队发送下一条消息，调整顺序或立即引导；展开子 Agent 和后台任务查看进展。 |
| 切换工作模式 | 点击输入框下方的当前模式。可选项和执行中能否切换取决于当前 Agent。 |
| 只看这次对话改了什么 | 当 Agent 提供会话差异时，在 Git 面板切换到「本会话」，按文件查看增删行和补丁。切回「工作区」可继续暂存和提交。 |
| 给 Agent 补充上下文 | 用 `@` 引用项目文件，输入 `/search` 搜索工作区。支持图片的模型还可以接收粘贴或拖入的图片。 |
| 管理模型与开销 | 用 `/model`、`/effort` 选择模型和推理强度，查看上下文占用、工具耗时和 Token 用量。 |
| 新对话沿用上次选择 | 连接 Hub 后默认开启，可在「通用设置」中关闭。Hub 按账号、Host 和 Agent 记住上次成功选择的权限、模型和思考强度，跨端同步。草稿中的手动选择优先。 |
| 从另一台设备继续 | 在 Host 列表查看哪些设备正忙或等待审批。重新打开会话时，FE 会同步历史和仍在运行的任务。 |

FE 按当前 Agent、工作区及用户权限显示可用操作。输入 `/` 查看该会话实际支持的命令。

## 连接架构

| 模式 | 请求路径 | 历史回放 |
| --- | --- | --- |
| 本机直连 | 浏览器中的 FE ↔ [Host](https://github.com/AgentsHarness/capri-host)（HTTP + SSE） | 直接加载完整内容 |
| 远程中继 | FE ↔ [Hub](https://github.com/AgentsHarness/capri-hub)（HTTP + WebSocket）↔ Host | 默认先取对话和工具摘要，展开时按需加载正文 |

**精简回放**让手机不必为查看一句结论下载整段构建日志。需要完整排查时，点击回放进度可一次补齐当前视图，包括已展开的子 Agent 记录。[交互演示 →](https://agents.benins.cn/harness/#lightweight)

**本机优先直连**：即使从 Hub 进入，选中本机时 FE 也会尝试直连该设备，失败则继续中继。Host 和 Hub 的访问令牌彼此独立；拒绝输入本机令牌不会退出 Hub。也可在设备菜单手动选择连接方式。

## 独立部署

**使用中继必须在自己的服务器上部署 [Capri Hub](https://github.com/AgentsHarness/capri-hub#部署中继)。** Hub 不内置网页。请将 FE 的生产构建产物部署在同一站点，由反向代理区分静态文件和接口。

v1.0.10 使用会话协议 v14。从 v1.0.9 升级时，请同步更新 Host、Hub 和独立部署的 FE，然后刷新浏览器。

1. 使用 Node.js 24 和 [`package.json`](package.json) 指定的 pnpm 版本构建：

   ```bash
   git clone https://github.com/AgentsHarness/capri-fe.git
   cd capri-fe
   pnpm install --frozen-lockfile
   pnpm run build
   ```

2. 将 `dist/` 的**内容**放在 HTTPS 站点根目录。静态路径找不到文件时回退到 `index.html`，保证刷新 `/settings` 等页面仍能打开。
3. 保留原始路径，将 `/api/` 代理到 Hub，将 `/ws/` 代理到 Hub 并支持 WebSocket 升级。两者都不能走静态页回退。默认 Compose 部署中，宿主机上的代理可访问 `127.0.0.1:8787`。
4. 打开站点，用自己的 Hub 访问令牌登录。左上角「添加 Host」会显示配对码，在目标电脑的 Host 设置中输入 Hub 地址与配对码。

不要把访问令牌写入 `VITE_*`、仓库或静态文件。`VITE_PROXY_TARGET` 只控制开发服务器代理，不会为生产环境配置后端。

## 本地开发

技术栈：React、TypeScript、Vite、Tailwind CSS、Zustand。先安装上述依赖，再选择一种模式，浏览器打开 <http://localhost:5173>。

```bash
pnpm run dev --host 127.0.0.1
```

如需联调本地 Hub，改用以下命令（macOS / Linux）：

```bash
VITE_PROXY_TARGET=http://127.0.0.1:8787 pnpm run dev --host 127.0.0.1
```

默认代理指向 `localhost:8765`，规则见 [vite.config.ts](vite.config.ts)。调试写操作时请使用隔离的 Host 和示例工作区，避免改动真实会话。

单屏和分屏共用一棵 React 组件树。会话组件通过 `usePane()` 取得当前屏的 store、传输连接和浮层容器；store 内通过 `paneOf(get)` 取得所属屏，用 `paneService` 创建按屏隔离的服务。不要在会话逻辑中直接使用桌面默认实例。主题和用户偏好仍由各屏共享。

| 入口 | 说明 |
| --- | --- |
| [src/api](src/api) | 连接模式、鉴权、HTTP 与实时事件 |
| [src/store/chat](src/store/chat) | 会话状态、历史回放和工具详情补全 |
| [src/components](src/components) · [src/theme](src/theme) | 桌面与移动端组件、主题和配色 |
| [会话与运行时协议](https://github.com/AgentsHarness/capri-host/blob/main/docs/capri-protocol.md) | 能力协商、事件格式和接口契约 |

提交变更前运行相关的 `pnpm exec vitest run <测试文件>`、`pnpm run lint` 和 `pnpm run build`。反馈界面问题请注明浏览器、屏幕尺寸、主题、Agent 和连接方式，截图前隐去私人信息。

[AgentsHarness](https://github.com/AgentsHarness) · [Capri Host](https://github.com/AgentsHarness/capri-host) · [Capri Hub](https://github.com/AgentsHarness/capri-hub) · [Linux.do](https://linux.do) · [MITNC-1.0 许可](LICENSE)
