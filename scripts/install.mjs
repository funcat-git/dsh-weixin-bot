#!/usr/bin/env node
/**
 * dsh-weixin-bot 自检脚本。
 *
 *   node scripts/install.mjs          检查环境
 *   node scripts/install.mjs --fix    顺手创建默认工作区目录
 *
 * 只读，不改 DSH 配置。任何一项不通过都会给出具体的修复命令。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const FIX = process.argv.includes('--fix')

let failed = 0
const ok = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`)
const bad = (m, hint) => { failed++; console.log(`  \x1b[31m✗\x1b[0m ${m}`); if (hint) console.log(`    → ${hint}`) }
const warn = (m, hint) => { console.log(`  \x1b[33m!\x1b[0m ${m}`); if (hint) console.log(`    → ${hint}`) }

console.log('\ndsh-weixin-bot 环境自检\n')

// 1. Node 版本
console.log('[1/5] Node.js')
const major = Number(process.versions.node.split('.')[0])
if (major >= 20) ok(`node ${process.versions.node}`)
else bad(`node ${process.versions.node} 太老`, '需要 Node >= 20，去 https://nodejs.org 装 LTS')

// 2. weixin-mcp
console.log('\n[2/5] weixin-mcp')
let apiPath = ''
try {
  const pkg = require.resolve('weixin-mcp/package.json')
  const dir = path.dirname(pkg)
  apiPath = path.join(dir, 'dist', 'api.js')
  const pkgJson = JSON.parse(fs.readFileSync(pkg, 'utf8'))
  if (fs.existsSync(apiPath)) ok(`weixin-mcp ${pkgJson.version} → ${apiPath}`)
  else bad(`weixin-mcp ${pkgJson.version} 缺 dist/api.js`, '重装：npm i weixin-mcp')
} catch {
  bad('weixin-mcp 未安装', 'npm i weixin-mcp   （或 npm i -g weixin-mcp）')
}

// 3. 账号目录
console.log('\n[3/5] 微信账号')
function accountsDir() {
  const env = (process.env.WEIXIN_MCP_DIR || '').trim()
  if (env) return env
  const openclaw = (process.env.OPENCLAW_STATE_DIR || process.env.CLAWDBOT_STATE_DIR || '').trim()
    || path.join(os.homedir(), '.openclaw')
  const oc = path.join(openclaw, 'openclaw-weixin', 'accounts')
  if (fs.existsSync(oc)) return oc
  return path.join(os.homedir(), '.weixin-mcp', 'accounts')
}
const dir = accountsDir()
if (!fs.existsSync(dir)) {
  bad(`账号目录不存在：${dir}`, 'npx weixin-mcp login')
} else {
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')
    && !f.endsWith('.sync.json') && !f.endsWith('.cursor.json')
    && f !== 'contacts.json' && f !== 'daemon.json')
  if (files.length === 0) {
    bad(`${dir} 里没有账号文件`, 'npx weixin-mcp login')
  } else {
    const scored = files.map(f => {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
        return { f, savedAt: d?.savedAt ? Date.parse(d.savedAt) : 0, hasToken: !!d?.token }
      } catch { return { f, savedAt: 0, hasToken: false } }
    }).filter(x => x.hasToken).sort((a, b) => b.savedAt - a.savedAt)
    if (scored.length === 0) bad(`${dir} 里的账号都没有 token`, 'npx weixin-mcp login')
    else {
      ok(`账号目录 ${dir}`)
      ok(`可用账号 ${scored.length} 个，最新：${scored[0].f}`)
      if (scored.length > 1) warn(`有 ${scored.length} 个账号，插件默认用最新的；要指定请设 WEIXIN_ACCOUNT_ID`)
    }
  }
}

// 4. 工作区目录
console.log('\n[4/5] 工作区')
const ws = (process.env.DSH_WEIXIN_BOT_WORKSPACE || '').trim()
  || path.join(os.homedir(), 'dsh-weixin-workspace')
if (fs.existsSync(ws)) {
  ok(`工作区 ${ws}`)
} else if (FIX) {
  try { fs.mkdirSync(ws, { recursive: true }); ok(`已创建 ${ws}`) }
  catch (e) { bad(`创建失败 ${ws}: ${e.message}`, '手动 mkdir 一下') }
} else {
  warn(`工作区不存在：${ws}`, '插件启动时会自动创建；也可以加 --fix 现在建')
}

// 5. 状态目录
console.log('\n[5/5] 状态目录')
const home = (process.env.DSH_WEIXIN_BOT_HOME || '').trim()
  || path.join(os.homedir(), '.dsh-weixin-bot')
if (fs.existsSync(home)) {
  const st = path.join(home, 'state.json')
  if (fs.existsSync(st)) {
    try {
      const s = JSON.parse(fs.readFileSync(st, 'utf8'))
      ok(`已有会话 ${s.sessionId ?? '(none)'} routeVersion=${s.routeVersion ?? 'none'}`)
    } catch { warn(`${st} 内容损坏`, '删掉它，插件会重建') }
  } else {
    ok(`${home}（还没有会话，首条消息会新建）`)
  }
} else {
  ok(`${home} 不存在（插件启动时自动创建）`)
}

console.log('')
if (failed === 0) {
  console.log('\x1b[32m全部通过。\x1b[0m 现在可以重启 dsh 了。\n')
  process.exit(0)
} else {
  console.log(`\x1b[31m${failed} 项未通过。\x1b[0m 按上面的提示修一下再跑一次。\n`)
  process.exit(1)
}
