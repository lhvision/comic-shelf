/**
 * @file e2e/global-setup.ts
 * @description Vitest `e2e` 项目的全局开发服务器探测与按需托管生命周期。
 *
 * 读取 `E2E_BASE_URL`（默认 `https://localhost:5173`）：若服务已就绪则直接复用且退出时不关闭；
 * 若尚未监听且目标为本机地址，则拉起 `vp dev` 并在 30s 内轮询至可访问，测试结束后整组清理进程。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import { setTimeout as delay } from 'node:timers/promises'

const DEFAULT_BASE_URL = 'https://localhost:5173'
const READY_TIMEOUT_MS = 30_000
const POLL_INTERVAL_MS = 250
const PROBE_TIMEOUT_MS = 2_000
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/** 探测目标 HTTP/HTTPS 地址是否已响应（HTTPS 忽略本地自签名证书校验，不修改全局环境变量）。 */
function probeServer(targetUrl: URL): Promise<boolean> {
  const request = targetUrl.protocol === 'https:' ? https.request : http.request
  const options =
    targetUrl.protocol === 'https:'
      ? { method: 'GET', timeout: PROBE_TIMEOUT_MS, rejectUnauthorized: false }
      : { method: 'GET', timeout: PROBE_TIMEOUT_MS }

  return new Promise((resolve) => {
    const req = request(targetUrl, options, (res) => {
      res.resume()
      resolve(res.statusCode !== undefined && res.statusCode < 500)
    })
    req.once('timeout', () => {
      req.destroy()
      resolve(false)
    })
    req.once('error', () => resolve(false))
    req.end()
  })
}

/** 优雅终止托管的 `vp dev` 进程组（POSIX 负 PID 整组终止，5s 未退则 SIGKILL 兜底）。 */
async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
  const signalGroup = (signal: NodeJS.Signals): boolean => {
    try {
      if (process.platform !== 'win32') process.kill(-child.pid!, signal)
      else child.kill(signal)
      return true
    } catch {
      return false
    }
  }
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
  })
  if (!signalGroup('SIGTERM')) return
  const forceKill = setTimeout(() => signalGroup('SIGKILL'), 5_000)
  forceKill.unref()
  await exited
  clearTimeout(forceKill)
}

/** Vitest globalSetup 入口：确保 E2E 目标服务可达，并在自启模式下返回异步清理回调。 */
export default async function setup(): Promise<(() => Promise<void>) | void> {
  const baseURL = process.env.E2E_BASE_URL?.trim() || DEFAULT_BASE_URL
  const targetUrl = new URL(baseURL)
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    throw new Error(`E2E_BASE_URL 仅支持 http:// 或 https:// 协议：${baseURL}`)
  }

  if (await probeServer(targetUrl)) return
  if (!LOCAL_HOSTS.has(targetUrl.hostname)) {
    throw new Error(`E2E 目标地址不可达，请先确认服务已启动：${baseURL}`)
  }

  const effectivePort = targetUrl.port || (targetUrl.protocol === 'https:' ? '443' : '80')
  const args = ['dev', '--port', effectivePort, '--strictPort']
  const child = spawn('vp', args, {
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let spawnError: Error | null = null
  child.once('error', (err) => {
    spawnError = err
  })

  let outputTail = ''
  const appendOutput = (chunk: Buffer) => {
    outputTail = (outputTail + chunk.toString()).slice(-1500)
  }
  child.stdout?.on('data', appendOutput)
  child.stderr?.on('data', appendOutput)

  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `E2E 开发服务器启动失败（code=${child.exitCode}, signal=${child.signalCode}）\n${outputTail}`,
      )
    }
    if (await probeServer(targetUrl)) {
      return () => stopServer(child)
    }
    await delay(POLL_INTERVAL_MS)
  }

  await stopServer(child)
  throw new Error(`等待 E2E 开发服务器就绪超时（${READY_TIMEOUT_MS}ms）：${baseURL}\n${outputTail}`)
}
