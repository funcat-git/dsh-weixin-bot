#!/usr/bin/env node
/**
 * 调用 weixin-mcp 登录微信机器人账号。
 *
 *   node scripts/login.mjs
 *
 * 等价于 npx weixin-mcp login，但会先检查 weixin-mcp 是否存在，
 * 并在登录后打印账号落盘位置，省得你到处找。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

let cli = ''
try {
  const pkg = require.resolve('weixin-mcp/package.json')
  cli = path.join(path.dirname(pkg), 'dist', 'cli.js')
} catch {
  console.error('weixin-mcp 未安装。先跑：npm i weixin-mcp')
  process.exit(1)
}

if (!fs.existsSync(cli)) {
  console.error(`找不到 CLI：${cli}\n重装：npm i weixin-mcp`)
  process.exit(1)
}

console.log(`使用 ${cli}\n`)

const child = spawn(process.execPath, [cli, 'login'], { stdio: 'inherit' })
child.on('exit', (code) => {
  if (code === 0) {
    const dir = (process.env.WEIXIN_MCP_DIR || '').trim()
      || path.join(os.homedir(), '.weixin-mcp', 'accounts')
    console.log(`\n账号已写入 ${dir}`)
    console.log('现在重启 dsh，插件会自动加载。')
  }
  process.exit(code ?? 0)
})
