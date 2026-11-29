# Changelog

## 0.2.1

修一个部署后才会暴露的问题：状态文件默认落在用户 home，换盘部署时会被写到意想不到的位置。

### 新增

- **`stateDir` 配置项**：`state.json` / `cursor.json` / `bot.log` 的存放目录，可填绝对路径。优先级：`stateDir` → 环境变量 `DSH_WEIXIN_BOT_HOME` → `~/.dsh-weixin-bot`。
  - 0.2.0 里 `HOME` 是模块级 `const`，在读到配置之前就固化了，改环境变量也无效。现在改成 `let` + `setHome(dir)`，在 `apply()` 开头按配置重定向。
  - 典型场景：DSH 装在 D 盘、想把机器人状态也放 D 盘，避免 `C:\Users\<你>\.dsh-weixin-bot` 里堆日志。

### 修复

- `cordis.patch.yml` 模板补上 `stateDir` 的注释说明。

## 0.2.0

首个对外发布版。在原自用版基础上做了可移植化和功能补全。

### 新增

- **媒体出站**：回复里写 `[[image: /abs/path]]`、`[[file: ...]]`、`[[video: ...]]`，插件会把标记抽出来走 `cdn.uploadMedia` + `sendImageMessage` / `sendFileMessage` / `sendVideoMessage`，剩余文字照常发文本。
- **mediaMaxBytes** 配置项（默认 50 MB），超限文件跳过并记 warn，不中断对话。
- **workspaceTitle** 配置项，自定义 DSH 侧边栏显示的工作区名。
- `scripts/install.mjs`：环境自检（Node 版本 / weixin-mcp / 账号 / 工作区 / 状态目录），`--fix` 可顺手建目录。
- `scripts/login.mjs`：包装 `weixin-mcp login`，登录后打印账号落盘路径。
- `docs/部署教程.md`：Windows / Linux / Docker 三套部署 + 验证清单 + 报错对照表 + 升级回滚。
- `package.json` 补齐 `exports` / `files` / `peerDependencies` / `engines` / `repository` / `bugs` / `homepage`。

### 变更

- **去掉硬编码路径**。原版写死 `apiPath` 和 `cwd` 两条绝对路径，换台机器就跑不起来。现在：
  - `apiPath` 走 `createRequire(import.meta.url).resolve` 动态解析 weixin-mcp，作为 `dependencies` 声明，`npm i` 后自动可用。
  - 仍保留 `WEIXIN_MCP_API_PATH` 环境变量和 `config.apiPath` 作为逃生舱。
  - `cwd` 默认 `~/dsh-weixin-workspace`，不存在会自动 mkdir。
- `stateDir` 支持 `DSH_WEIXIN_BOT_HOME` 环境变量（原来只能用 `config.stateDir`）。
- 工作区目录在 `apply()` 开头就 `mkdirSync({recursive:true})`，避免 `registry.create` 因目录不存在而失败。
- 配置项从散落各处收敛到一个 `cfg` 对象，全部可选，全部有默认值。
- `dsh.bundle.patch` 指向自带的 `cordis.patch.yml`，DSH 自动叠加。

### 修复

- **账号选择按 `savedAt` 降序**。原版注释说要取最新，但实现依赖 `readdir` 顺序，多账号场景下可能读到早已失效的旧 token。
- **selfId 取值顺序**明确为 `ilink_bot_id` 优先，其次 token 前缀，最后 `userId`。用错会把用户发的每条消息都当成自己发的跳过。
- `cdn.js` 加载失败不再抛错，降级为「只能发文字」并记 warn。

### 保留

- 单会话复用 + `ROUTE_VERSION` 失效路由重建逻辑，原样不动。这段是解决 `NO_ADAPTER` 的关键。
- `assistant/message` 去重（`sentIds`，上限 200）。
- `turn/end` 异常时推送告警。
- 长轮询游标持久化到 `cursor.json`。

## 0.1.0

内部自用版，未发布。

