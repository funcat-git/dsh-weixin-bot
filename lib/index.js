/**
 * dsh-weixin-bot — 微信 ↔ DeepSeek Harness 常驻桥
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { pathToFileURL } from 'node:url'

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'

import { createRequire } from 'node:module'

const nodeRequire = createRequire(import.meta.url)

function resolveApiPath() {
  const explicit = process.env.WEIXIN_MCP_API_PATH?.trim()
  if (explicit) return explicit
  try {
    const pkg = nodeRequire.resolve('weixin-mcp/package.json')
    return path.join(path.dirname(pkg), 'dist', 'api.js')
  } catch {
    throw new Error('weixin-mcp not installed: run npm i weixin-mcp, or set WEIXIN_MCP_API_PATH')
  }
}

export const name = 'dsh-weixin-bot'
export const inject = ['agents']

// 回复里可以带 [[image: /abs/path.png]] / [[file: ...]] / [[video: ...]] 标记，
// 插件会把这些标记抽出来走媒体通道，剩下的文字照常发文本。
const MEDIA_RE = /\[\[(image|file|video)\s*:\s*([^\]\n]+)\]\]/g

let HOME = process.env.DSH_WEIXIN_BOT_HOME?.trim() || path.join(os.homedir(), '.dsh-weixin-bot')
let STATE_FILE = path.join(HOME, 'state.json')
let CURSOR_FILE = path.join(HOME, 'cursor.json')
let LOG_FILE = path.join(HOME, 'bot.log')

// state.json / cursor.json / bot.log 的存放目录。
// 优先级：配置 stateDir -> 环境变量 DSH_WEIXIN_BOT_HOME -> ~/.dsh-weixin-bot。
// 默认落在用户 home，多实例或多盘部署时用 stateDir 挪走。
function setHome(dir) {
  const next = String(dir || '').trim()
  if (!next || next === HOME) return HOME
  HOME = next
  STATE_FILE = path.join(HOME, 'state.json')
  CURSOR_FILE = path.join(HOME, 'cursor.json')
  LOG_FILE = path.join(HOME, 'bot.log')
  return HOME
}

function ensureHome() {
  try { fs.mkdirSync(HOME, { recursive: true }) } catch { /* ignore */ }
}

function flog(line) {
  try {
    ensureHome()
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`)
  } catch { /* ignore */ }
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } catch { return {} }
}

function writeState(patch) {
  ensureHome()
  const next = { ...readState(), ...patch }
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 2)) } catch { /* ignore */ }
  return next
}

function resolveAccountsDir(cfg) {
  if (cfg.accountsDir) return cfg.accountsDir
  const env = process.env.WEIXIN_MCP_DIR?.trim()
  if (env) return env
  const oc = path.join(
    process.env.OPENCLAW_STATE_DIR?.trim() || path.join(os.homedir(), '.openclaw'),
    'openclaw-weixin', 'accounts',
  )
  if (fs.existsSync(oc)) return oc
  return path.join(os.homedir(), '.weixin-mcp', 'accounts')
}

function isAccountFile(f) {
  return f.endsWith('.json')
    && !f.endsWith('.sync.json')
    && !f.endsWith('.cursor.json')
    && f !== 'contacts.json'
    && f !== 'daemon.json'
}

function loadAccount(dir, logger) {
  let files = []
  try { files = fs.readdirSync(dir).filter(isAccountFile) } catch (e) {
    logger.warn(`[weixin-bot] accounts dir unreadable: ${dir} (${e?.message ?? e})`)
    return undefined
  }
  if (files.length === 0) return undefined
  const wanted = process.env.WEIXIN_ACCOUNT_ID?.trim()
  let file = wanted ? `${wanted}.json` : undefined
  if (!file) {
    // 没有显式指定时，按 savedAt 取最新（savedAt 缺失则退回文件 mtime），
    // 否则 readdir 的字典序第一个往往是很久以前已失效的 token。
    const scored = files.map(f => {
      let savedAt = 0
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
        if (d?.savedAt) savedAt = Date.parse(d.savedAt) || 0
        if (!d?.token) savedAt = -1
      } catch { savedAt = -1 }
      if (!savedAt || savedAt < 0) {
        try { savedAt = fs.statSync(path.join(dir, f)).mtimeMs } catch { savedAt = 0 }
      }
      return { f, savedAt }
    }).filter(x => x.savedAt > 0)
    scored.sort((a, b) => b.savedAt - a.savedAt)
    file = scored[0]?.f
  }
  if (!file) return undefined
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
    if (!data?.token) return undefined
    return { ...data, accountId: file.replace(/\.json$/, '') }
  } catch (e) {
    logger.warn(`[weixin-bot] account read failed: ${file} (${e?.message ?? e})`)
    return undefined
  }
}

function textOf(msg) {
  const items = Array.isArray(msg?.item_list) ? msg.item_list : []
  return items
    .filter(i => i && i.type === 1 && i.text_item)
    .map(i => i.text_item.text)
    .join('\n')
    .trim()
}

// 入站 item_list 的媒体类型映射（与 weixin-mcp/dist/messaging.js 一致）
const INBOUND_MEDIA = {
  2: { kind: 'image', ext: '.jpg' },
  3: { kind: 'voice', ext: '.silk' },
  4: { kind: 'file', ext: '' },
  5: { kind: 'video', ext: '.mp4' },
}

function inboundItems(msg) {
  const items = Array.isArray(msg?.item_list) ? msg.item_list : []
  const texts = []
  const media = []
  for (const it of items) {
    if (!it) continue
    if (it.type === 1 && it.text_item?.text) {
      texts.push(it.text_item.text)
      continue
    }
    const spec = INBOUND_MEDIA[it.type]
    if (!spec) continue
    const node =
      spec.kind === 'image' ? it.image_item :
      spec.kind === 'file' ? it.file_item :
      spec.kind === 'video' ? it.video_item :
      it.voice_item
    if (!node) continue
    media.push({
      kind: spec.kind,
      fileName: node.file_name || '',
      url: node.url || node.media?.full_url || '',
      encryptParam: node.media?.encrypt_query_param || '',
      aesKey: node.aeskey || node.media?.aes_key || '',
    })
  }
  return { text: texts.join('\n').trim(), media }
}


function chunkText(text, limit) {
  if (text.length <= limit) return [text]
  const out = []
  let rest = text
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit)
    if (cut < limit * 0.5) cut = limit
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n+/, '')
  }
  if (rest) out.push(rest)
  return out
}

export async function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console
  const log = (lvl, msg) => {
    flog(`${lvl} ${msg}`)
    const fn = logger[lvl] ?? logger.info
    try { fn.call(logger, `[weixin-bot] ${msg}`) } catch { /* ignore */ }
  }

  const cfg = {
    apiPath: config.apiPath || resolveApiPath(),
    cwd: config.cwd || process.env.DSH_WEIXIN_BOT_WORKSPACE?.trim() || path.join(os.homedir(), 'dsh-weixin-workspace'),
    textChunkLimit: Number(config.textChunkLimit) || 1800,
    allowFrom: Array.isArray(config.allowFrom) ? config.allowFrom : [],
    retryDelayMs: Number(config.retryDelayMs) || 3000,
    debug: config.debug === true,
    provider: config.provider || '',
    model: config.model || '',
    mediaMaxBytes: Number(config.mediaMaxBytes) || 50 * 1024 * 1024,
    workspaceTitle: config.workspaceTitle || '微信机器人',
    stateDir: config.stateDir || process.env.DSH_WEIXIN_BOT_HOME?.trim() || '',
  }

  setHome(cfg.stateDir)
  flog(`=== apply start pid=${process.pid} ===`)
  // 工作区目录必须存在，registry.create 不会替你建。
  try {
    fs.mkdirSync(cfg.cwd, { recursive: true })
  } catch (err) {
    log('warn', `workspace dir create failed: ${cfg.cwd} (${err?.message ?? err})`)
  }


  const mod = await import(pathToFileURL(cfg.apiPath).href)
  const { getUpdates, sendTextMessage, DEFAULT_BASE_URL, WeixinAuthError } = mod
  let cdn = null
  try {
    const cdnPath = path.join(path.dirname(cfg.apiPath), 'cdn.js')
    if (fs.existsSync(cdnPath)) cdn = await import(pathToFileURL(cdnPath).href)
  } catch (err) {
    log('warn', `cdn.js load failed: ${err?.message ?? err}`)
  }

  // 逐个把入站媒体落到本地，返回给 agent 的文字描述。
  // 下载失败不中断，只降级成一行说明，让 agent 知道有东西但拿不到。
  const collectInbound = async (msg) => {
    const parsed = inboundItems(msg)
    if (parsed.media.length === 0) return parsed.text
    const dir = path.join(HOME, 'inbox')
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch {
      log('warn', `inbox mkdir failed: ${dir}`)
    }
    const notes = []
    let idx = 0
    for (const item of parsed.media) {
      idx += 1
      const base = `${Date.now()}-${idx}`
      const ext = item.fileName ? path.extname(item.fileName) : ''
      const name = item.fileName || `${item.kind}-${base}${ext}`
      const abs = path.join(dir, base + (ext || '.bin'))
      try {
        if (item.encryptParam && item.aesKey && cdn?.downloadMediaToFile) {
          await cdn.downloadMediaToFile(
            { encryptQueryParam: item.encryptParam, aesKey: item.aesKey },
            abs,
          )
        } else if (item.url) {
          const res = await fetch(item.url)
          if (!res.ok) throw new Error(`http ${res.status}`)
          fs.writeFileSync(abs, Buffer.from(await res.arrayBuffer()))
        } else {
          throw new Error('no downloadable payload')
        }
        const size = fs.statSync(abs).size
        const label = item.kind === 'image' ? '图片'
          : item.kind === 'video' ? '视频'
          : item.kind === 'voice' ? '语音'
          : '文件'
        notes.push(`[收到${label}: ${abs} (${size} B, 原始名 ${name})]`)
        log('info', `inbound media saved ${item.kind} ${abs} ${size}B`)
      } catch (err) {
        notes.push(`[收到${item.kind}但下载失败: ${err?.message ?? err}]`)
        log('warn', `inbound media failed ${item.kind}: ${err?.message ?? err}`)
      }
    }
    return [parsed.text, ...notes].filter(Boolean).join('\n')
  }


  ensureHome()
  const readCursor = () => {
    try { return JSON.parse(fs.readFileSync(CURSOR_FILE, 'utf8')).cursor ?? '' } catch { return '' }
  }
  const writeCursor = (cursor) => {
    try { fs.writeFileSync(CURSOR_FILE, JSON.stringify({ cursor })) } catch { /* ignore */ }
  }

  const accountsDir = resolveAccountsDir(config)
  const account = loadAccount(accountsDir, logger)
  if (account === undefined) {
    log('warn', `未找到微信账号（${accountsDir}），插件保持空闲`)
    return
  }
  const baseUrl = account.baseUrl || DEFAULT_BASE_URL
  // selfId 必须是 bot 自己的 id（形如 xxx@im.bot），不是 account.userId。
  // account.userId 存的是 ilink_user_id —— 那是「人类用户」的 id，也就是给你发消息的那个人；
  // 用它当 selfId 会把用户发来的每一条消息都当成自己发的而跳过。
  // bot id 可从 token 推出：token 形如 "<botid>@im.bot:<secret>"。
  const selfId = account.ilink_bot_id
    || (account.token ? String(account.token).split(':')[0] : '')
    || account.userId || account.user_id || ''
  log('info', `account=${account.accountId} self=${selfId} peer=${account.userId ?? '(none)'} cwd=${cfg.cwd}`)

  const agents = ctx.agents
  log('info', `ctx.agents keys=${Object.keys(agents ?? {}).join(',')}`)
  // 以前恢复出来的会话可能自己记着一条失效的模型路由（例如旧配置里的
  // opencode/deepseek-v4-flash-free），resume 后 agentOptions 会被会话自带的
  // 选择覆盖，导致每次 turn 都以 NO_ADAPTER 结束。这种会话无法靠传
  // agentOptions 修好，只能换成新会话 id 重建。
  const ROUTE_VERSION = 'workbuddy-v1'
  const saved = readState()
  const savedVersion = saved.routeVersion
  const reuseAllowed = savedVersion === ROUTE_VERSION
  const resumeSessionId = reuseAllowed ? saved.sessionId : undefined
  if (!reuseAllowed && saved.sessionId) {
    log('info', `session ${saved.sessionId} was bound to an obsolete route (routeVersion=${savedVersion ?? 'none'}); minting a new one`)
  }
  let sessionId = SessionId(resumeSessionId || `session-${crypto.randomUUID()}`)
  writeState({ sessionId, routeVersion: ROUTE_VERSION })
  log('info', `sessionId=${sessionId}`)
  let record
  let opening

  async function openSession() {
    log('info', `openSession enter sessionId=${sessionId}`)
    const live = agents.get(sessionId)
    if (live !== undefined) {
      log('info', 'agents.get hit, reuse')
      return { agent: live, handle: undefined, sessionId }
    }
    // 插件自建的会话没有「当前选择」这一步，必须显式给 provider/model，
    // 否则 followup 时 driver 会报
    //   agent "<id>" has no provider/model: set AgentOptions.provider and
    //   AgentOptions.model or record a model selection
    const route = resolveRoute()
    log('info', `route=${route.provider}/${route.model}`)
    if (resumeSessionId !== undefined) {
      try {
        const resumed = await agents.resume({ resumeSessionId: sessionId, agentOptions: route })
        log('info', `resumed session ${sessionId}`)
        return { agent: resumed.agent, handle: resumed, sessionId }
      } catch (e) {
        log('info', `resume failed: ${e?.message ?? e}`)
      }
    }
    try {
      const created = await agents.create({
        sessionId,
        meta: { cwd: cfg.cwd },
        agentOptions: route,
      })
      log('info', `created session ${sessionId} keys=${Object.keys(created ?? {}).join(',')}`)
      return { agent: created.agent, handle: created, sessionId }
    } catch (e) {
      log('error', `create failed: ${e?.stack ?? e?.message ?? e}`)
      throw e
    }
  }

  async function getSession() {
    if (record !== undefined) return record
    if (opening !== undefined) return opening
    opening = openSession().then(r => { record = r; return r }).finally(() => { opening = undefined })
    return opening
  }

  // agents.create() 只造会话，不会在 workspace registry 里登记工作区。
  // 不登记的话 DSH 侧栏里根本看不到这个工作区，会话也没有归属，
  // 所以这里显式 create + attachSession 一次。
  async function ensureWorkspace(sessionId) {
    try {
      const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
      if (registry === undefined) {
        log('warn', 'workspaceRegistry 不可用，跳过工作区登记')
        return
      }
      const ws = await registry.create(cfg.cwd, cfg.workspaceTitle)
      await ws.attachSession(sessionId)
      log('info', `workspace ready id=${ws.id} title=${ws.title} path=${ws.path}`)
    } catch (e) {
      log('error', `workspace ensure failed: ${e?.message ?? e}`)
    }
  }

  // 解析本会话该用哪个 provider/model。
  // 优先级：cordis 配置里写死的 > 宿主 agentDefaultModel 服务 > llm 服务探测 > 兜底常量。
  // 注意：必须选一个「已注册适配器」的 provider，否则 turn 会以
  //   no adapter registered for provider "<x>" (NO_ADAPTER) 结束。
  function resolveRoute() {
    if (cfg.provider && cfg.model) return { provider: cfg.provider, model: cfg.model }
    try {
      const svc = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined
      if (svc && typeof svc.currentSelection === 'function') {
        const sel = svc.currentSelection()
        if (sel?.provider && sel?.model) {
          log('info', `route from host default ${sel.provider}/${sel.model}`)
          return { provider: sel.provider, model: sel.model }
        }
      }
    } catch (e) {
      log('warn', `agentDefaultModel unavailable: ${e?.message ?? e}`)
    }
    try {
      const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
      if (llm && typeof llm.listProviders === 'function') {
        const ps = llm.listProviders() || []
        log('info', `llm providers = ${JSON.stringify(ps).slice(0, 300)}`)
      }
    } catch (e) {
      log('warn', `llm probe failed: ${e?.message ?? e}`)
    }
    const fallback = cfg.fallbackRoute || { provider: 'deepseek-official', model: 'deepseek-v4-flash' }
    log('warn', `fallback route ${fallback.provider}/${fallback.model}`)
    return fallback
  }

  let replyTarget = { to: '', contextToken: '' }
  let workspaceEnsured = false
  const sentIds = new Set()

  function splitMedia(text) {
    const media = []
    const plain = String(text).replace(MEDIA_RE, (_m, kind, raw) => {
      const p = raw.trim().replace(/^["']|["']$/g, '')
      if (p) media.push({ kind: String(kind).toLowerCase(), path: p })
      return ''
    }).replace(/\n{3,}/g, '\n\n').trim()
    return { plain, media }
  }

  async function sendMedia(item) {
    const abs = path.resolve(item.path)
    if (!fs.existsSync(abs)) { log('warn', `media missing: ${abs}`); return }
    const st = fs.statSync(abs)
    if (!st.isFile()) { log('warn', `media not a file: ${abs}`); return }
    if (st.size > cfg.mediaMaxBytes) { log('warn', `media too large: ${abs} ${st.size}`); return }
    if (!cdn?.uploadMedia) { log('warn', 'media skipped: cdn.js unavailable'); return }
    const mediaType = item.kind === 'image' ? 'image' : item.kind === 'video' ? 'video' : 'file'
    const uploaded = await cdn.uploadMedia({ source: abs, mediaType, toUserId: replyTarget.to, token: account.token, baseUrl })
    const send = mediaType === 'image' ? mod.sendImageMessage : mediaType === 'video' ? mod.sendVideoMessage : mod.sendFileMessage
    if (typeof send !== 'function') { log('warn', `media skipped: ${mediaType} unsupported`); return }
    const resp = await send(replyTarget.to, uploaded, account.token, baseUrl, replyTarget.contextToken)
    log('info', `media sent ${mediaType} ${path.basename(abs)} ${JSON.stringify(resp ?? {}).slice(0, 120)}`)
  }

  async function deliver(text) {
    if (!text || !replyTarget.to) {
      log('warn', `deliver skipped (text=${!!text} to=${replyTarget.to})`)
      return
    }
    const { plain, media } = splitMedia(text)
    for (const part of chunkText(plain, cfg.textChunkLimit)) {
      try {
        const resp = await sendTextMessage(replyTarget.to, part, account.token, baseUrl, replyTarget.contextToken)
        log('info', `sent ${JSON.stringify(resp).slice(0, 160)}`)
      } catch (err) {
        log('error', `send failed: ${err?.message ?? err}`)
      }
    }
    for (const item of media) {
      try {
        await sendMedia(item)
      } catch (err) {
        log('error', `media failed: ${err?.message ?? err}`)
      }
    }
  }

  ctx.on('session/event', (session, event) => {
    const sid = session?.header?.id
    if (record === undefined) return
    if (sid !== record.sessionId) return
    if (event?.type !== 'assistant/message') return
    const msg = event.data?.message
    if (!msg || !Array.isArray(msg.content)) return
    const id = msg.id ?? msg.messageId
    if (id !== undefined) {
      if (sentIds.has(id)) return
      sentIds.add(id)
      if (sentIds.size > 200) sentIds.clear()
    }
    const text = msg.content.filter(b => b?.type === 'text' && b.text).map(b => b.text).join('\n').trim()
    log('info', `assistant/message text=${text.slice(0, 100)}`)
    if (!text) return
    void deliver(text)
  })

  ctx.on('session/event', (session, event) => {
    if (record === undefined) return
    if (session?.header?.id !== record.sessionId) return
    if (event?.type !== 'turn/end') return
    const reason = event.data?.reason
    log('info', `turn/end ${JSON.stringify(reason ?? {}).slice(0, 800)}`)
    if (reason?.kind === 'error') {
      const detail = reason.error ?? reason.failure ?? {}
      void deliver(`⚠️ 本轮异常结束\n${detail.code ?? 'UNKNOWN'}: ${detail.message ?? 'unknown error'}`)
    }
  }, { global: true })

  ctx.effect(() => {
    let stopped = false
    const tick = async () => {
      let cursor = readCursor()
      log('info', `poll loop start cursor=${cursor ? 'yes' : 'empty'}`)
      while (!stopped) {
        try {
          const resp = await getUpdates(account.token, baseUrl, cursor)
          if (stopped) break
          if (resp?.get_updates_buf) {
            cursor = resp.get_updates_buf
            writeCursor(cursor)
          }
          const msgs = Array.isArray(resp?.msgs) ? resp.msgs : []
          if (msgs.length > 0) log('info', `poll got ${msgs.length} msg(s)`)
          for (const m of msgs) {
            if (stopped) break
            if (cfg.debug) log('debug', 'RAW ' + JSON.stringify(m).slice(0, 900))
            const from = String(m?.from_user_id ?? '')
            if (!from || from === selfId) {
              log('info', `skip RAW ${JSON.stringify(m).slice(0, 900)}`)
              continue
            }
            const text = await collectInbound(m)
            if (!text) continue
            if (cfg.allowFrom.length > 0 && !cfg.allowFrom.includes(from)) {
              log('warn', `ignore non-whitelist from=${from}`)
              continue
            }
            replyTarget = { to: from, contextToken: m?.context_token ?? '' }
            log('info', `← ${from}: ${text.slice(0, 120)}`)
            try {
              const r = await getSession()
              if (!workspaceEnsured) {
                workspaceEnsured = true
                await ensureWorkspace(r.sessionId)
              }
              const message = createUserMessage({
                content: [{ type: 'text', text }],
                source: { kind: 'user' },
              })
              log('info', 'followup dispatching')
              r.agent.followup(message)
              await r.agent.whenIdle()
              log('info', '→ turn done')
            } catch (err) {
              log('error', `inbound failed: ${err?.stack ?? err?.message ?? err}`)
              record = undefined
              await deliver(`⚠️ 处理消息出错：${err?.message ?? err}`)
            }
          }
        } catch (err) {
          if (stopped) break
          if (err instanceof WeixinAuthError) {
            log('error', '微信授权失效，需要重新登录')
            break
          }
          log('warn', `poll error: ${err?.message ?? err}`)
          await new Promise(r => setTimeout(r, cfg.retryDelayMs))
        }
      }
      log('info', 'poll loop exit')
    }
    void tick()
    return () => { stopped = true }
  }, 'dsh-weixin-bot.poll')

  // 启动即建好会话，确保它在 DSH 里是活的、能出现在会话列表里，而不是等第一条消息才创建
  try {
    const r = await getSession()
    log('info', `prewarm session ready ${r.sessionId}`)
    workspaceEnsured = true
    await ensureWorkspace(r.sessionId)
  } catch (e) {
    log('error', `prewarm failed: ${e?.stack ?? e?.message ?? e}`)
  }

  log('info', '常驻入站已启动')
}
