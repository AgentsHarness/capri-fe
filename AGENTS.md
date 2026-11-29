# 项目规则

## 目录分层

```
src/
  api/         传输层（client / transport / credentials / rpc/* / types/*）
  store/       zustand：chat/（actions / events / history / turn）+ 其余小 store
  scrollback/  滚动区的纯逻辑（不 import react）
  lib/         无状态工具
  theme/       配色、字体、字形
  hooks/       跨组件复用的 hook
  commands/    slash 命令表
  components/  视图，按领域分组见下
```

- `components/` 只放视图与和该视图绑定的 hook；纯逻辑放 `src/scrollback/`、`src/lib/`。新逻辑文件不要落在 `components/` 下。
- 组件分组：`shell/`（App 外壳：TopBar / GuestTopBar / BlockViewer / 主题与层错误提示）、`session/`（会话列表、历史、统计与各类信息弹窗，含会话状态图标）、`approvals/`（审批与应答卡片）、`panels/`（按领域分二级目录：`host/` host 与访客/用户管理、`models/` 自定义模型、`tools/` MCP/扩展/工作流、`git/` Git 面板、`settings/` 设置类面板）、`ui/`（无领域语义的原子组件：图标、Markdown/ANSI 渲染、图片预览、通用菜单行样式）、`composer/`、`scrollback/`（滚动区：WorkspaceBar 状态栏与状态芯片、条目渲染、工具详情与目录选择）。
- 依赖方向单向：`api → store → components`。`api` 不 import `store`/`components`，`store` 不 import `components`。类型可以反向引用（`import type`），值不行。
- 组件分组之间：`scrollback/` 不 import `shell/`；`ui/` 不 import 任何其它组件分组（`composer/`、`shell/`、`scrollback/`、`session/`、`panels/`、`approvals/`）。
- 用完整相对路径，不建 barrel：`from '../ui/IconGlyph'`，不要为了缩短而加 `index.ts` 再导出。`src/api/types.ts` 与 `src/store/chat.ts` 是历史入口，新增模块直接引具体文件。
- 传输层按职责拆在 `src/api/local/`：`guest`（访客身份与令牌槽）、`auth`（门禁与近路钥匙）、`routes`（近路发现与验证）、`mode`（连接模式判定）、`net`（HTTP / 鉴权头 / abort 分桶）、`live`（WS / SSE / 事件扇出）。各模块导出 mixin 对象，由 `localTransport.ts` 在模块尾部 `Object.assign` 挂到 `LocalTransportImpl.prototype`。
- mixin 方法一律写成 `method(this: TransportCtx, …)`，`TransportCtx`（`src/api/local/ctx.ts`）是实例的编译期契约。字段声明在 `LocalTransportImpl`；公开方法由 `ctx.ts` 的映射类型从各 mixin 对象自动汇总成 `TransportApi`（`MixinApi` 去掉 `this`），**新增 public 方法不用再手写签名**。只有跨 mixin 的内部辅助方法要写进 `TransportInternals`，否则会被当成公开方法出现在 `Transport` 上；新增 mixin 则要同时登记到 `ctx.ts` 的 `LocalMixins` 和 `localTransport.ts` 的 `Object.assign`。

## 界面改动不做浏览器自动化验证

- 涉及界面（UI / 布局 / 样式 / 交互 / 渲染数据）的需求，改完**默认不跑 playwright、不起 dev server 做浏览器验证**。直接说明改了哪些文件、在哪个入口能看到什么效果，由用户自己打开页面确认并反馈结果。
- 只有用户主动要求时才做浏览器验证（例如"你去浏览器验一下 / 跑 playwright / 帮我点一遍"）。届时按 `.grok/skills/capri-playwright/SKILL.md` 的流程走，尤其注意：8765 是真机 host，只能只读探测，任何会改会话/配置状态的操作都要用隔离 host。
- 单元测试（`npx vitest run`）只跑改动相关的、`npx tsc -b`、`npx oxlint` 属于常规收尾，不受上面限制，照常跑。

## 界面文案、图标这类交互设计微调不写测试

- 改文案、换图标（lucide ↔ 自绘 SVG ↔ 字符）、调间距 / 配色这类呈现层的改动，不为它新增测试，也不写「断言某个文案 / 图标类名存在」的用例——那保护不了任何逻辑。
- 测试只在改动涉及逻辑时写：数据变换、分支判定、请求体、store 状态、协议契约。
- 手上已有断言旧字符 / 旧文案的用例（例如 `getByText('⚠ 异常')`），改完实现把那条断言换成对行为的断言、或直接删掉，别为了让它变绿去放宽别的断言。

## 测试要能抓住缺陷，不要凑覆盖率

判断一句：把这个测试保护的实现改坏，它会红吗？答不上来就是在统计行数。写完绿了不算数。

三种常见的无效写法（本仓库里真实存在过；不是禁令清单——纯函数一条 `toBe` 对照可以是好测试）：

```ts
// 1) 重言式：右侧是实现副本，改了实现测试跟着改，永远绿
expect(SPINNER_INTERVAL_MS).toBe(133)
expect(SPINNER_FRAMES).toHaveLength(8)

// 2) 只跑 happy path：行被执行了、分支没被区分
it('渲染列表', () => {
  render(<List items={[a, b]} />)
  expect(screen.getByText(a)).toBeInTheDocument()
})

// 3) 只断言内部 mock 被调用，不断言用户可见结果
expect(fake.askBtw).toHaveBeenCalled()
```

写测试时：

- 构造能区分出错的输入（边界、失败路径、守卫两侧），不要只走默认路径。
- 断言可观察结果（DOM / 返回值 / store / wire 上的请求体）。断言协议契约（`transport.*`、`fetch` 请求体）合理；断言 `fake.internalHelper` 是弱的。
- 覆盖率盯分支：`vitest.config.ts` 的 `coverage.thresholds` 是棘轮，只许往上。只涨行不涨分支，说明又在补 happy path。
- 用例红了先读实现，别放宽断言。本仓库多次是测试写错、实现是对的（以为 `/v1/models` 失败后会继续试 `/models`，实际首个成功即返回；以为 `'@@@'` 会回落成 `'model'`，实际是 `'---'`）。
- `vi.stubGlobal('fetch', vi.fn(async () => …))` 的参数元组是空的，断言 `mock.calls[0][0]` 会被 `tsc -b` 判越界。要写 `vi.fn(async (url: string, init?: RequestInit) => …)`。
- 模板串里 `` `\\${cmd}` `` 会得到字面 `\hat`。用 `'\\' + cmd` 拼接。

评估一批测试有没有用，用 `python3 scripts/mutate.py`（一次性审计，不是每条新测试的必做步骤）。用法见脚本头注释。

## 单文件行数上限 800 行

- `src/` 下每个 `.ts` / `.tsx` 文件不得超过 800 行（按文件总行数，`*.test.ts` / `*.test.tsx` / `*.d.ts` 不计）。`pnpm run lint` 里已经带上这项检查，`pnpm run check:size` 单独跑。
- `scripts/file-size-baseline.json` 记录拆分前就已超标的存量文件及当时行数，是棘轮：**基线项只能下降或持平**，行数涨了即失败；不在基线里的新文件一旦超过 800 行也失败。
- 基线项降到 800 行以内（或文件已删除）不算失败，普通运行只提示「可清理」。
- 拆分或重构后跑 `node scripts/check-file-size.mjs --update-baseline` 重写基线：只收录当前 >800 行的文件，顺带清掉可清理项。不要为了让检查变绿去手工调大基线行数。
