# dsh-weixin-bot

> 把微信变成 DeepSeek Harness 的遥控器。微信发一句话，DSH 里跑一轮 agent，回复原样推回微信。

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（下称 DSH）插件。装上之后 dsh 启动时自动加载，不需要额外进程、不需要开端口、不需要反向代理。

```
你（微信） → 微信机器人账号 → weixin-mcp（长轮询 getUpdates）
                                     ↓
                             dsh-weixin-bot 插件
                                     ↓
                         DSH agent session（带工具、能读写文件）
                                     ↓
                         assistant/message 事件 → 推回微信
```

DSH 侧边栏里会出现一个叫「微信机器人」的工作区，所有微信消息都进这一个会话，上下文连续。

---

## 目录

- [特性](#特性)
- [前置条件](#前置条件)
- [五分钟快速开始](#五分钟快速开始)
- [详细安装](#详细安装)
- [配置项](#配置项)
- [发图片和文件](#发图片和文件)
- [工作原理](#工作原理)
- [常见问题](#常见问题)
- [安全提醒](#安全提醒)
- [开发](#开发)
- [License](#license)

---

## 特性

| 特性 | 说明 |
|---|---|
| **常驻桥** | 一个 DSH 插件，随 dsh 启动自动加载。没有守护进程、没有 systemd 单元、没有端口 |
| **单会话复用** | 所有微信消息都进同一个 DSH 会话，上下文连续。会话失效时自动重建 |
| **文本 + 图片 + 文件 + 视频** | 回复里写 `[[image: /abs/path]]` 就能把本地文件推到微信 |
| **零硬编码路径** | `weixin-mcp` 从 npm 依赖自动解析，工作区默认落在 `~/dsh-weixin-workspace` |
| **长消息自动切分** | 超过 1800 字按换行切开分条发送，不会截断 |
| **白名单** | `allowFrom` 限定哪些微信联系人能驱动你的 agent |
| **错误可见** | agent 报错、轮询失败都会作为微信消息推给你，不会静默失败 |

---

## 前置条件

| 依赖 | 要求 | 说明 |
|---|---|---|
| **DeepSeek Harness** | `>= 0.1.0-rc.6` | 宿主。插件跑在它的 cordis 插件树里 |
| **Node.js** | `>= 20` | DSH 自带运行时，一般不用单独装 |
| **微信机器人账号** | — | 用 `weixin-mcp login` 扫码登录，见下 |

### 关于「微信机器人账号」

**这不是个人微信号协议。**

本项目走的是微信官方 **ilink bot** 通道，机器人账号 ID 形如 `abc123def456@im.bot`。你需要一个已开通机器人能力的账号（企业微信机器人 / 微信对话开放平台 / 类似渠道下发的 `im.bot` 身份），然后用 `weixin-mcp` 扫码或 token 登录。

个人微信号的 hook 注入、UIAutomation 模拟点击、iPad Pad 协议**都不在**本项目范围内——那些方案要么锁微信版本、要么随时被风控，和这里的长轮询桥是两套东西。

拿不到 `im.bot` 账号的话，这个插件对你没用。请先确认你有账号，再往下看。

---

## 五分钟快速开始

假设你已经装好 DSH，并且能用 `dsh web` 启动它。

```bash
# 1. 装 weixin-mcp 并登录微信机器人
npm i -g weixin-mcp
weixin-mcp login          # 终端出二维码，手机扫
weixin-mcp status         # 确认 token 有效

# 2. 装插件（官方方式，自动处理依赖和 bundles）
dsh plugin --profile web add dsh-weixin-bot

# 3. 自检
node $DSH_HOME/profiles/web/node_modules/dsh-weixin-bot/scripts/install.mjs

# 4. 重启 dsh
dsh web
```

微信里给机器人发一句「你好」，DSH 里应该立刻出现一轮对话。

如果卡住了，跳到 [常见问题](#常见问题)。

---

## 详细安装

### 第 0 步：确认 DSH 能跑

```bash
dsh --version
```

应该输出类似 `0.1.0-rc.6` 的版本号。低于 `0.1.0-rc.6` 的话插件加载会失败——`peerDependencies` 里的 `@deepseek-ai/dsh-llm` 等接口在这个版本才稳定。

```bash
dsh --profile web --dump-config
```

这条能打出 profile 的插件树，说明 profile 目录是好的。

### 第 1 步：确认 DSH_HOME 在哪

DSH 所有用户数据都在一个根目录下，默认 `~/.dsh`：

| 平台 | 默认路径 |
|---|---|
| Windows | `C:\Users\<你>\.dsh` |
| macOS | `/Users/<你>/.dsh` |
| Linux | `/home/<你>/.dsh` |

被 `DSH_HOME` 环境变量覆盖时以环境变量为准。

```bash
echo $DSH_HOME       # Linux/macOS，空则用默认
echo $env:DSH_HOME   # Windows PowerShell
```

profile 目录是 `$DSH_HOME/profiles/<profile名>/`，里面长这样：

```
$DSH_HOME/profiles/web/
├── package.json          ← 插件依赖 + bundles 列表
├── cordis.yml            ← profile 根，一般是空数组 []
├── cordis.patch.yml      ← 你自己的覆盖层
├── pnpm-workspace.yaml
└── node_modules/         ← 插件实际安装位置
```

---

### 第 2 步：装 weixin-mcp 并登录

```bash
npm i -g weixin-mcp
```

或者不想全局装：

```bash
npx weixin-mcp login
```

> 如果 `npm i -g` 权限报错（Linux/macOS 常见），改用 `npm i -g --prefix ~/.local weixin-mcp` 并把 `~/.local/bin` 加进 `PATH`，或者干脆在项目目录 `npm i weixin-mcp` 用 `npx`。

登录：

```bash
weixin-mcp login
```

终端会打印一个二维码（或者给一个链接）。用手机微信扫，成功后：

```bash
weixin-mcp status
weixin-mcp accounts list
```

预期输出类似：

```
账号目录：/home/me/.weixin-mcp/accounts
可用账号：1 个
  - abc123def456-im-bot.json  (abc123def456@im.bot)  保存于 2026-11-27T06:20:29Z
```

账号文件落在：

| 平台 | 路径 |
|---|---|
| Windows | `C:\Users\<你>\.weixin-mcp\accounts\` |
| macOS / Linux | `~/.weixin-mcp/accounts/` |

> **目录解析优先级**（插件和 CLI 完全一致，所以永远读同一份登录态）：
> 1. `config.accountsDir`（插件配置）
> 2. 环境变量 `WEIXIN_MCP_DIR`
> 3. `~/.openclaw/openclaw-weixin/accounts`（存在才用，兼容旧版 openclaw）
> 4. `~/.weixin-mcp/accounts`
>
> 装了多个账号时，默认取 `savedAt` 最新的那个；想指定就设 `WEIXIN_ACCOUNT_ID=<文件名去掉 .json>`。

---

### 第 3 步：装插件

#### 方式 A：`dsh plugin`（推荐）

```bash
dsh plugin --profile web add dsh-weixin-bot
```

`dsh plugin` 会把参数原样转发给 profile 目录里的 pnpm，所以 `add` / `remove` / `why` 都能用。它会自动：
- 把 `dsh-weixin-bot` 写进 profile 的 `dependencies`
- 装进 `$DSH_HOME/profiles/web/node_modules/`
- 读插件 `package.json` 里的 `dsh.bundle.patch`，自动把 patch 叠进插件树

> `dsh plugin` 依赖 pnpm。报 `pnpm failed in profile directory` 就是 pnpm 没装：`npm i -g pnpm`，或用下面的方式 B/C。

#### 方式 B：从 GitHub 源码装

```bash
git clone https://github.com/funcat-git/dsh-weixin-bot.git
cd dsh-weixin-bot
npm install
dsh plugin --profile web add file:$PWD
```

Windows PowerShell 里 `$PWD` 换成 `(Get-Location).Path`。

#### 方式 C：手动拷（调试插件本体时用）

```bash
# 1. 拷进 profile 的 node_modules
cp -r dsh-weixin-bot $DSH_HOME/profiles/web/node_modules/
```

`$DSH_HOME/profiles/web/package.json` 改两处：

```json
{
  "dependencies": {
    "dsh-weixin-bot": "file:./node_modules/dsh-weixin-bot"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "... 原有的 bundles ...",
        "dsh-weixin-bot"
      ]
    }
  }
}
```

**两处缺一不可**：`dependencies` 让 node 能 `import` 到，`dsh.profile.bundles` 让它进插件树。

#### 方式 D：npm 包（如果已发布）

```bash
npm i dsh-weixin-bot
dsh plugin --profile web add dsh-weixin-bot
```

---

### 第 4 步：自检

```bash
cd $DSH_HOME/profiles/web
node node_modules/dsh-weixin-bot/scripts/install.mjs
```

预期输出：

```
dsh-weixin-bot 环境自检

[1/5] Node.js
  ✓ node 22.23.2

[2/5] weixin-mcp
  ✓ weixin-mcp 1.7.8 → /home/me/.nvm/versions/node/v22.23.2/lib/node_modules/weixin-mcp/dist/api.js

[3/5] 微信账号
  ✓ 账号目录 /home/me/.weixin-mcp/accounts
  ✓ 可用账号 1 个，最新：abc123def456-im-bot.json

[4/5] 工作区
  ! 工作区不存在：/home/me/dsh-weixin-workspace
    → 插件启动时会自动创建；也可以加 --fix 现在建

[5/5] 状态目录
  ✓ /home/me/.dsh-weixin-bot 不存在（插件启动时自动创建）

全部通过。现在可以重启 dsh 了。
```

想顺手把工作区建出来：`node .../install.mjs --fix`。

任何一项打了 `✗`，输出里会带修复建议。

---

### 第 5 步：重启并验证

```bash
dsh web
```

或者如果你的 profile 不叫 `web`：

```bash
dsh --profile <你的profile名>
```

启动日志里找这几行：

```
[weixin-bot] account=abc123def456-im-bot self=abc123def456@im.bot peer=oXxXxXxXxXxXxXx...@im.wechat cwd=/home/me/dsh-weixin-workspace
[weixin-bot] poll loop start cursor=empty
[weixin-bot] route=<provider>/<model>
[weixin-bot] prewarm session ready session-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
[weixin-bot] workspace ready id=ws-1 title=微信机器人 path=/home/me/dsh-weixin-workspace
[weixin-bot] 常驻入站已启动
```

**六行全齐 = 装好了。** 少哪行看 [常见问题](#常见问题)。

然后微信里给机器人发一句「你好」。DSH 侧边栏会出现「微信机器人」工作区，会话里出现一轮对话，回复会在几秒内推回微信。

日志也写在 `~/.dsh-weixin-bot/bot.log`：

```bash
tail -f ~/.dsh-weixin-bot/bot.log
```

### 第 6 步：验证媒体出站（可选）

微信里让机器人回一句带图片的话：

```
你：把 README 截图发我
机器人：好的
       [[image: /home/me/dsh-weixin-workspace/shot.png]]
```

插件会把 `[[image: ...]]` 抽出来走媒体通道，剩余文字照常发文本。

---

## 配置项

全部可选，写在 `cordis.patch.yml` 的 `config` 里。插件自带的 `cordis.patch.yml` 里每一项都有注释，想覆盖就在**你自己的** profile `cordis.patch.yml` 里写同名字段。

```yaml
- insert:
    - id: weixin-bot
      name: 'dsh-weixin-bot'
      config:
        cwd: 'D:/my-agent-workspace'
        workspaceTitle: '微信助手'
        allowFrom:
          - 'oXxXxXxXxXxXxXxXxXxXxXx@im.wechat'
        textChunkLimit: 1500
```

| 键 | 默认值 | 说明 |
|---|---|---|
| `apiPath` | 自动解析 | `weixin-mcp/dist/api.js` 的绝对路径。只有 `weixin-mcp` 装在非常规位置时才需要填。也可以用环境变量 `WEIXIN_MCP_API_PATH` |
| `cwd` | `~/dsh-weixin-workspace` | agent 的工作目录。不存在会在启动时自动创建。也可以用环境变量 `DSH_WEIXIN_BOT_WORKSPACE` |
| `workspaceTitle` | `微信机器人` | DSH 侧边栏显示的工作区名 |
| `stateDir` | `~/.dsh-weixin-bot` | 存 sessionId 和轮询游标。删掉等于重置会话。也可以用环境变量 `DSH_WEIXIN_BOT_HOME` |
| `accountsDir` | 自动解析 | 微信账号目录，优先级见上一节 |
| `textChunkLimit` | `1800` | 单条消息切分上限（字符数）。微信侧建议不超过 1800 |
| `retryDelayMs` | `3000` | 轮询失败后的重试间隔（毫秒） |
| `allowFrom` | `[]` | wxid 白名单。**空数组 = 谁都能聊**，生产环境务必配 |
| `provider` | 空 | 留空跟随宿主默认模型；填了就强制指定 |
| `model` | 空 | 同上 |
| `mediaMaxBytes` | `52428800` | 单个媒体文件上限（50 MB），超限跳过 |
| `debug` | `false` | 打印原始入站报文，排查用 |

### 环境变量速查

| 变量 | 作用 |
|---|---|
| `WEIXIN_MCP_API_PATH` | 覆盖 `apiPath` |
| `WEIXIN_MCP_DIR` | 覆盖微信账号目录 |
| `WEIXIN_ACCOUNT_ID` | 指定用哪个账号（文件名去掉 `.json`） |
| `DSH_WEIXIN_BOT_HOME` | 覆盖 `stateDir` |
| `DSH_WEIXIN_BOT_WORKSPACE` | 覆盖 `cwd` |

---

## 发图片和文件

在 agent 的回复里写标记：

```
报表已经生成。

[[image: /home/me/report.png]]
[[file: /home/me/data.xlsx]]
[[video: /home/me/demo.mp4]]
```

规则：

- 支持 `image` / `file` / `video` 三种，大小写不敏感
- 路径**建议写绝对路径**；相对路径按 DSH 进程的 cwd 解析
- 路径两边的引号会被自动去掉
- 不存在的文件、不是普通文件的、超过 `mediaMaxBytes` 的，都会跳过并写一条 `warn` 日志，**不会让整轮对话失败**
- 一个回复里可以写多个标记，按出现顺序发
- 标记被剥离后，如果剩余文字为空，就只发媒体不发文本

### 媒体发送的已知限制

微信 CDN 那边有个冷会话限制：**刚建立对话的前几分钟能发媒体，冷掉的会话发媒体会返回 `-2 prepare failed`**（`uploadMedia` 成功但 `sendImageMessage` 被拒）。

实测结论：

- 这个 `-2` **跟 `context_token` 无关**——传空串也能成功，传了有效 token 也可能失败
- 触发条件是「会话冷热」而不是「文件大小」或「发送频率」
- 绕法：先发一条文字把会话焐热，再发媒体；或者让用户先发一条消息

失败时日志长这样：

```
[weixin-bot] media failed: Weixin API rejected request (-2): prepare failed
```

重试通常也没用，等对话活跃了再发。

---

## 工作原理

### 入站

插件在 `ctx.effect()` 里跑一个不阻塞的 `tick()` 长轮询：

1. `getUpdates(token, baseUrl, cursor)` 拉新消息
2. 把 `resp.get_updates_buf` 写回 `cursor.json`
3. 跳过 `from === selfId`（自己发的）
4. `allowFrom` 非空时做白名单过滤
5. 取出 `item_list` 里 `type === 1` 的 `text_item`
6. 记下 `replyTarget = { to: from, contextToken: msg.context_token }`
7. `createUserMessage({ content, source: { kind: 'user' } })` → `agent.followup()` → `await agent.whenIdle()`

### 出站

监听 `session/event`：

- `assistant/message` → 取最后一条 text block → `deliver()`
- 用 `sentIds` Set 去重（上限 200），避免同一个 message 被推两次
- `turn/end` 且 `reason.kind === 'error'` → 推一条错误告警给你

`deliver()` 先 `splitMedia()` 剥离媒体标记，`chunkText()` 切分文本，逐段 `sendTextMessage()`，再逐条发媒体。

### 会话复用与 ROUTE_VERSION

插件把 `sessionId` 存在 `state.json`：

```json
{
  "sessionId": "session-9b7f13ec-b607-48e9-958b-54903f651a13",
  "routeVersion": "workbuddy-v1"
}
```

启动时：

1. `agents.get(sessionId)` —— 会话还在，直接用
2. 不在就 `agents.resume({ resumeSessionId, agentOptions: route })` —— 从磁盘恢复
3. 还不行就 `agents.create({ sessionId, meta: { cwd }, agentOptions: route })` —— 新建

`routeVersion` 是插件的路由版本号。**不匹配时强制换新 sessionId**——因为老会话里记着的模型路由可能已经失效，继续用会抛 `NO_ADAPTER`。这是踩过的坑，别改。

### 工作区

`ensureWorkspace(sessionId)` 调 `ctx.get('workspaceRegistry').create(cwd, title)` 再 `ws.attachSession(sessionId)`。老版本 DSH 没有 `workspaceRegistry` 服务，插件会打一条 `warn` 然后继续工作，只是侧边栏不显示工作区。

---

## 常见问题

### 插件加载了但微信没反应

按顺序查：

1. **账号有效吗**
   ```bash
   weixin-mcp status
   ```
   返回 `用户未登录` 就是 token 废了，重新 `weixin-mcp login`。

2. **轮询起来了吗**
   ```bash
   tail -50 ~/.dsh-weixin-bot/bot.log
   ```
   找 `poll loop start cursor=empty`。没有这行说明插件没加载。

3. **selfId 对吗**
   日志里 `self=` 后面应该是 `xxx@im.bot`，**不是** `xxx@im.wechat`。用错的话，用户发的每条消息都会被当成自己发的跳过，表现就是「完全没反应」。

4. **消息真到了吗**
   ```bash
   weixin-mcp poll --reset
   ```
   直接看底层能不能拉到消息。能拉到但插件没反应 → 插件侧问题；拉不到 → 账号/网络问题。

### NO_ADAPTER

会话里记着一条失效的模型路由。

插件已经处理了这种情况（`routeVersion` 不匹配就换新 sessionId）。如果还出现：

```bash
rm ~/.dsh-weixin-bot/state.json
```

重启 dsh。下次消息会开一个新会话。

### 侧边栏看不到工作区

`workspaceRegistry` 服务不可用，通常是 DSH 版本太老。插件会打一条 `warn` 然后继续工作，只是侧边栏不显示。功能不受影响。

### 回复重复发

同一个 `assistant/message` 被推了两次。检查是不是装了两份插件：

```bash
ls $DSH_HOME/profiles/web/node_modules/dsh-weixin-bot
ls ~/dsh-plugins/dsh-weixin-bot
```

`bundles` 列表里也检查一下有没有重复的 `dsh-weixin-bot`。

---

### weixin-mcp not installed

```
Error: weixin-mcp not installed: run npm i weixin-mcp, or set WEIXIN_MCP_API_PATH
```

插件从自己的依赖树里 `resolve('weixin-mcp/package.json')` 失败。

修法二选一：

```bash
# A. 装进 profile 的 node_modules
cd $DSH_HOME/profiles/web && npm i weixin-mcp

# B. 指绝对路径
export WEIXIN_MCP_API_PATH=/path/to/weixin-mcp/dist/api.js
```

### 长消息被截断

`textChunkLimit` 调小（比如 1500）。切分优先在换行处断，避免切在句子中间。

### 中文乱码

插件所有文件都是 UTF-8 无 BOM。Windows 上如果是 `Get-Content` 看日志乱码，加 `-Encoding UTF8`：

```powershell
Get-Content ~/.dsh-weixin-bot/bot.log -Tail 50 -Encoding UTF8
```

### 想重置对话

```bash
rm ~/.dsh-weixin-bot/state.json ~/.dsh-weixin-bot/cursor.json
```

重启 dsh。

### 想换个工作区

```yaml
config:
  cwd: '/new/path'
  workspaceTitle: '新工作区'
```

旧工作区不会自动删除，需要的话手动清。

### 怎么卸载

```bash
dsh plugin --profile web remove dsh-weixin-bot
rm -rf ~/.dsh-weixin-bot ~/dsh-weixin-workspace
```

微信账号保留在 `~/.weixin-mcp/accounts/`，其他工具还能用。

---

## 安全提醒

这三条不是免责声明，是真会出事：

1. **`~/.weixin-mcp/accounts/*.json` 里是明文 token**，能直接以你的机器人身份发消息。别提交到 git、别贴给别人、别截图。本项目 `.gitignore` 已经挡了 `*.log` 和 `node_modules/`，但账号文件在你 home 目录下、天然不在仓库里——注意别手贱 `git add -f`。

2. **`allowFrom` 留空 = 任何能给这个机器人发消息的人都能驱动你的 agent**，包括让它读你 `cwd` 下的文件、执行命令、把内容发回去。生产环境务必配白名单。先 `weixin-mcp contacts` 拿到对方的 wxid，再填进去。

3. **agent 拥有 `cwd` 下的读写权限**。别把 `cwd` 指到 `~/Documents`、`~/.ssh`、项目源码根目录这类地方。单独开一个空目录给它。

---

## 开发

```bash
git clone https://github.com/funcat-git/dsh-weixin-bot.git
cd dsh-weixin-bot
npm install

node --check lib/index.js       # 语法检查
npm run doctor                  # 环境自检
npm run login                   # 登录微信
```

改完插件后不用重装，DSH 的插件树支持热重载；如果没生效就重启 dsh。

### 目录结构

```
dsh-weixin-bot/
├── lib/index.js          插件本体。单文件，无构建步骤，改完直接跑
├── scripts/
│   ├── install.mjs       环境自检（Node / weixin-mcp / 账号 / 工作区 / 状态目录）
│   └── login.mjs         包装 weixin-mcp login，登录后打印落盘路径
├── docs/
│   └── 部署教程.md        Windows / Linux / Docker 三套详细部署 + 排查表
├── cordis.patch.yml      bundle patch，DSH 自动叠加
├── package.json          依赖声明 + dsh.bundle.patch 指针
├── CHANGELOG.md          版本改动
├── README.md             你正在看的这个
└── LICENSE               MIT
```

### 加功能往哪改

| 想做的事 | 改哪 |
|---|---|
| 换消息切分规则 | `lib/index.js` 的 `chunkText()` |
| 加媒体类型 | `lib/index.js` 的 `MEDIA_RE` 和 `sendMedia()` |
| 改入站过滤 | `lib/index.js` 的 `tick()` 里 `allowFrom` 那段 |
| 换默认模型 | `lib/index.js` 的 `resolveRoute()` 里 `fallback` |
| 加新的出站通道 | `lib/index.js` 的 `deliver()` |

---

### 本地测插件

不装 DSH 也能测核心逻辑——把 `apply(ctx, config)` 用一个假 ctx 喂进去：

```js
const ctx = {
  logger: { info: console.log, warn: console.warn, error: console.error },
  agents: { get: () => undefined, resume: async () => { throw 0 }, create: async () => ({ agent: { followup() {}, whenIdle: async () => {} } }) },
  get: (n) => n === 'workspaceRegistry' ? { create: async () => ({ attachSession: async () => {} }) } : undefined,
  on: () => {},
  effect: (fn) => { const c = fn(); setTimeout(c, 500) },
}
await (await import('./lib/index.js')).apply(ctx, {})
```

配合 `WEIXIN_MCP_API_PATH` 指向一个 stub `api.js`，就能在没有真账号的情况下跑通全链路。

---

## 相关项目

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) —— 宿主
- [weixin-mcp](https://www.npmjs.com/package/weixin-mcp) —— 微信 ilink bot 协议实现，本插件的底层依赖

---

## License

MIT
