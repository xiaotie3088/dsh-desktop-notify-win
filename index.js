import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { fileURLToPath } from 'node:url'

export const name = 'desktop-notify'
export const inject = ['webServer']

// Cordis 4.0.0-rc.12 (`@deepseek-ai/cordis`, shipped with DSH 0.2.2-rc.2 起) 移除了
// `ctx.root`. 根 context 现在是 `ctx[Context.root]`, 也就是 `Symbol.for('cordis.root')`;
// 读取旧的 `ctx.root` 会抛 `cannot get property "root" without inject`.
const ROOT = Symbol.for('cordis.root')

const SCRIPT = fileURLToPath(new URL('./notify.ps1', import.meta.url))
const SETTINGS_FILE = fileURLToPath(new URL('./settings.json', import.meta.url))
const LOG = fileURLToPath(new URL('./notify-debug.log', import.meta.url))
const CLICK_LOG = fileURLToPath(new URL('./notify-click.log', import.meta.url))
const SOUND_DIR = fileURLToPath(new URL('./sounds/', import.meta.url))
const CUSTOM_SOUND = SOUND_DIR + 'custom.wav'
const API_BASE = '/dsh-desktop-notify/api'
const ROUTE = API_BASE + '/config'
const SOUND_ROUTE = API_BASE + '/sound'
const CONFIRM_ROUTE = API_BASE + '/confirm'
const CONFIRM_PENDING_ROUTE = API_BASE + '/confirm/pending'
const CONFIRM_ACK_ROUTE = API_BASE + '/confirm/ack'
const BUILD = 19
const MAX_SOUND_BYTES = 8 * 1024 * 1024
const CONFIRM_WAIT_MS = 3800
const APPROVAL_TTL_MS = 150000

const LABELS = {
  allow: '允许一次',
  working: '处理中…',
  allowed: '✓ 已允许',
  fail: '去应用确认',
}

const DEFAULTS = {
  style: 'solid',
  radius: 12,
  animationMs: 260,
  approvalButton: true,
  accent: '#1f6beb',
  background: '#202020',
  text: '#ffffff',
  width: 400,
  durationMs: 20000,
  sound: true,
  soundPreset: 'system',
  soundStart: 0,
  soundLength: 1.6,
  corner: 'br',
  marginX: 16,
  marginY: 16,
  opacity: 0.97,
}

function log(event) {
  try {
    const line = JSON.stringify({ t: new Date().toISOString(), ...event }) + '\n'
    try {
      if (statSync(LOG).size > 256 * 1024) truncateSync(LOG)
    } catch {
      // first write
    }
    appendFileSync(LOG, line)
  } catch {
    // never break the host
  }
}

function clamp(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

function color(value, fallback) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : fallback
}

function sanitize(input, base) {
  const source = input && typeof input === 'object' ? input : {}
  const next = { ...base }
  next.accent = color(source.accent, base.accent)
  next.background = color(source.background, base.background)
  next.text = color(source.text, base.text)
  next.width = clamp(source.width, 240, 720, base.width)
  next.durationMs = clamp(source.durationMs, 3000, 120000, base.durationMs)
  next.marginX = clamp(source.marginX, 0, 400, base.marginX)
  next.marginY = clamp(source.marginY, 0, 400, base.marginY)
  next.opacity = clamp(source.opacity, 0.5, 1, base.opacity)
  next.radius = Math.round(clamp(source.radius, 0, 24, base.radius))
  next.animationMs = Math.round(clamp(source.animationMs, 0, 600, base.animationMs))
  next.sound = source.sound === undefined ? base.sound : Boolean(source.sound)
  next.soundPreset = source.soundPreset === 'custom' ? 'custom' : 'system'
  next.soundStart = Math.round(clamp(source.soundStart, 0, 600, base.soundStart) * 10) / 10
  next.soundLength = Math.round(clamp(source.soundLength, 0.2, 30, base.soundLength) * 10) / 10
  next.approvalButton = source.approvalButton === undefined ? base.approvalButton : Boolean(source.approvalButton)
  next.style = source.style === 'glass' || source.style === 'solid' ? source.style : base.style
  next.corner = ['br', 'bl', 'tr', 'tl'].includes(source.corner) ? source.corner : base.corner
  return next
}

function loadSettings(config) {
  let stored = {}
  try {
    if (existsSync(SETTINGS_FILE)) stored = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'))
  } catch {
    stored = {}
  }
  return sanitize({ ...config, ...stored }, { ...DEFAULTS })
}

function saveSettings(settings) {
  try {
    writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2) + '\n')
  } catch (error) {
    log({ evt: 'save-error', message: String(error) })
  }
}

// Notification sounds. The browser decodes whatever the user picked (mp3, m4a,
// ogg, wav...) and uploads a canonical 44.1 kHz mono 16-bit WAV, so the popup
// only ever has to hand one format to SoundPlayer. Trimming the clip to the
// chosen start/length is then plain byte slicing here, and the cut file is
// cached by a hash of (source, start, length).
function wavInfo(buffer) {
  if (!buffer || buffer.length < 44) return null
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null
  let offset = 12
  let fmt = null
  let data = null
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ' && body + 16 <= buffer.length) {
      fmt = {
        format: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        blockAlign: buffer.readUInt16LE(body + 12),
        bits: buffer.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      data = { offset: body, size: Math.min(size, buffer.length - body) }
      break
    }
    offset = body + size + (size % 2)
  }
  if (!fmt || !data) return null
  if (fmt.format !== 1 || fmt.bits !== 16 || fmt.channels !== 1 || fmt.blockAlign !== 2 || !fmt.sampleRate) return null
  return { sampleRate: fmt.sampleRate, frames: Math.floor(data.size / 2), dataOffset: data.offset }
}

function customSoundInfo() {
  try {
    const size = statSync(CUSTOM_SOUND).size
    const info = wavInfo(readFileSync(CUSTOM_SOUND))
    return {
      exists: true,
      bytes: size,
      durationMs: info ? Math.round((info.frames / info.sampleRate) * 1000) : 0,
    }
  } catch {
    return { exists: false, bytes: 0, durationMs: 0 }
  }
}

function pruneClips() {
  try {
    const clips = readdirSync(SOUND_DIR)
      .filter((name) => name.startsWith('clip-') && name.endsWith('.wav'))
      .map((name) => ({ name, at: statSync(SOUND_DIR + name).mtimeMs }))
      .sort((a, b) => a.at - b.at)
    for (const clip of clips.slice(0, Math.max(0, clips.length - 6))) {
      try {
        unlinkSync(SOUND_DIR + clip.name)
      } catch {
        // another popup may still be loading it
      }
    }
  } catch {
    // no directory yet
  }
}

function ensureClip(settings) {
  try {
    const source = statSync(CUSTOM_SOUND)
    const hash = createHash('sha1')
      .update([source.size, Math.round(source.mtimeMs), settings.soundStart, settings.soundLength].join(':'))
      .digest('hex')
      .slice(0, 10)
    const clipPath = SOUND_DIR + 'clip-' + hash + '.wav'
    if (existsSync(clipPath)) return clipPath

    const buffer = readFileSync(CUSTOM_SOUND)
    const info = wavInfo(buffer)
    if (!info) return ''
    const duration = info.frames / info.sampleRate
    const maxStart = Math.max(0, duration - 0.2)
    const start = Math.min(Math.max(0, Number(settings.soundStart) || 0), maxStart)
    const length = Math.min(Math.max(0.2, Number(settings.soundLength) || 1.6), Math.max(0.2, duration - start))
    const startFrame = Math.round(start * info.sampleRate)
    const frames = Math.max(1, Math.min(Math.round(length * info.sampleRate), info.frames - startFrame))
    const bytes = frames * 2
    const cut = Buffer.alloc(44 + bytes)
    cut.write('RIFF', 0)
    cut.writeUInt32LE(36 + bytes, 4)
    cut.write('WAVE', 8)
    cut.write('fmt ', 12)
    cut.writeUInt32LE(16, 16)
    cut.writeUInt16LE(1, 20)
    cut.writeUInt16LE(1, 22)
    cut.writeUInt32LE(info.sampleRate, 24)
    cut.writeUInt32LE(info.sampleRate * 2, 28)
    cut.writeUInt16LE(2, 32)
    cut.writeUInt16LE(16, 34)
    cut.write('data', 36)
    cut.writeUInt32LE(bytes, 40)
    buffer.copy(cut, 44, info.dataOffset + startFrame * 2, info.dataOffset + startFrame * 2 + bytes)

    // Keep clips at a predictable loudness so a quiet recording is still
    // audible and a hot one does not jump out of the speakers.
    let peak = 0
    for (let index = 44; index < cut.length; index += 2) peak = Math.max(peak, Math.abs(cut.readInt16LE(index)))
    if (peak > 0) {
      const gain = Math.min(4, 16384 / peak)
      if (Math.abs(gain - 1) > 0.02) {
        for (let index = 44; index < cut.length; index += 2) {
          const value = Math.max(-32768, Math.min(32767, Math.round(cut.readInt16LE(index) * gain)))
          cut.writeInt16LE(value, index)
        }
      }
    }

    mkdirSync(SOUND_DIR, { recursive: true })
    writeFileSync(clipPath, cut)
    pruneClips()
    return clipPath
  } catch (error) {
    log({ evt: 'sound-clip-error', message: String(error) })
    return ''
  }
}

async function handleSound(req, res) {
  if (req.method === 'GET') {
    let url
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      url = null
    }
    if (url?.searchParams.get('meta')) {
      respond(res, 200, customSoundInfo())
      return
    }
    let payload
    try {
      payload = readFileSync(CUSTOM_SOUND)
    } catch {
      respond(res, 404, { error: 'missing' })
      return
    }
    res.writeHead(200, {
      'content-type': 'audio/wav',
      'content-length': payload.length,
      'cache-control': 'no-store',
      'x-dsh-notify-build': String(BUILD),
    })
    res.end(payload)
    return
  }
  if (req.method === 'POST') {
    try {
      const body = await readJson(req)
      const data = typeof body.data === 'string' ? body.data : ''
      if (!data) {
        respond(res, 400, { ok: false, error: 'data' })
        return
      }
      const buffer = Buffer.from(data, 'base64')
      if (buffer.length < 256 || buffer.length > MAX_SOUND_BYTES) {
        respond(res, 413, { ok: false, error: 'size' })
        return
      }
      if (!wavInfo(buffer)) {
        respond(res, 415, { ok: false, error: 'format' })
        return
      }
      mkdirSync(SOUND_DIR, { recursive: true })
      writeFileSync(CUSTOM_SOUND, buffer)
      const info = customSoundInfo()
      log({ evt: 'sound-upload', bytes: buffer.length, durationMs: info.durationMs })
      respond(res, 200, { ok: true, ...info })
      return
    } catch (error) {
      log({ evt: 'sound-upload-error', message: String(error) })
      respond(res, 500, { ok: false, error: 'internal' })
      return
    }
  }
  respond(res, 405, { ok: false, error: 'method' })
}

const BRIDGE_KEY = Symbol.for('dsh-desktop-notify.approval-bridge')

// The native card cannot answer an approval by itself: the pending request is
// settled by the Web GUI's approval waterfall. The popup therefore POSTs a
// confirm command to this local bridge, the open GUI polls it, answers its own
// pending approval, and acknowledges so the card can show the result.
function bridgeState() {
  let state = globalThis[BRIDGE_KEY]
  if (!state) {
    state = {
      token: randomBytes(18).toString('hex'),
      approvals: new Map(),
      commands: new Map(),
      waiters: new Map(),
      pendingWaiters: new Set(),
    }
    globalThis[BRIDGE_KEY] = state
  }
  if (!state.pendingWaiters) state.pendingWaiters = new Set()
  return state
}

function rememberApproval(info) {
  const state = bridgeState()
  const now = Date.now()
  state.approvals.set(info.id, { ...info, at: now })
  for (const [id, record] of state.approvals) {
    if (now - record.at > APPROVAL_TTL_MS) state.approvals.delete(id)
  }
}

function pruneCommands() {
  const state = bridgeState()
  const now = Date.now()
  for (const [id, command] of state.commands) {
    if (now - command.at > 30000) state.commands.delete(id)
  }
}

function wakePendingWaiters() {
  const state = bridgeState()
  const waiters = [...state.pendingWaiters]
  state.pendingWaiters.clear()
  for (const wake of waiters) {
    try {
      wake()
    } catch {
      // the response already closed
    }
  }
}

const CONFIRM_ROUTES_KEY = Symbol.for('dsh-desktop-notify.confirm-routes')

function responseHeaders() {
  return {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-dsh-notify-build': String(BUILD),
  }
}

function respond(res, status, data) {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, responseHeaders())
  res.end(JSON.stringify(data))
}

async function readJson(req) {
  let raw = ''
  for await (const chunk of req) raw += chunk
  try {
    return JSON.parse(raw || '{}')
  } catch {
    return {}
  }
}

async function handleConfirm(req, res) {
  if (req.method !== 'POST') return respond(res, 405, { ok: false, error: 'method' })
  const state = bridgeState()
  const token = req.headers['x-dsh-notify-token']
  if (Array.isArray(token) ? token[0] !== state.token : token !== state.token) {
    log({ evt: 'confirm-token-rejected' })
    return respond(res, 403, { ok: false, error: 'token' })
  }
  try {
    const body = await readJson(req)
    const id = typeof body.id === 'string' ? body.id : ''
    const record = state.approvals.get(id)
    const now = Date.now()
    if (!record || now - record.at > APPROVAL_TTL_MS) {
      log({ evt: 'confirm-stale', id })
      return respond(res, 200, { ok: false, confirmed: false, reason: 'stale' })
    }
    pruneCommands()
    state.commands.set(id, {
      id,
      sessionId: record.sessionId,
      toolName: record.toolName,
      callId: record.callId,
      at: now,
    })
    wakePendingWaiters()
    log({ evt: 'confirm-request', id, tool: record.toolName, sessionId: record.sessionId })
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        state.waiters.delete(id)
        state.commands.delete(id)
        log({ evt: 'confirm-timeout', id })
        resolve({ ok: false, confirmed: false, reason: 'timeout' })
      }, CONFIRM_WAIT_MS)
      state.waiters.set(id, (payload) => {
        clearTimeout(timer)
        state.waiters.delete(id)
        state.commands.delete(id)
        resolve(payload)
      })
    })
    respond(res, 200, result)
  } catch (error) {
    log({ evt: 'confirm-error', message: String(error) })
    respond(res, 500, { ok: false, confirmed: false, reason: 'error' })
  }
}

function handlePending(req, res) {
  if (req.method !== 'GET') return respond(res, 405, { ok: false, error: 'method' })
  pruneCommands()
  const state = bridgeState()
  const deliver = () => {
    respond(res, 200, { commands: [...state.commands.values()] })
  }
  if (state.commands.size > 0) {
    deliver()
    return
  }
  // Long-poll: the browser keeps one request open instead of running a
  // 500 ms timer, which Chromium may throttle when the DSH window is hidden
  // on another virtual desktop. A command wakes the request immediately.
  let settled = false
  let timer
  const finish = () => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    state.pendingWaiters.delete(finish)
    deliver()
  }
  timer = setTimeout(finish, 20000)
  state.pendingWaiters.add(finish)
  res.on('close', () => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    state.pendingWaiters.delete(finish)
  })
}

async function handleAck(req, res) {
  if (req.method !== 'POST') return respond(res, 405, { ok: false, error: 'method' })
  try {
    const body = await readJson(req)
    const id = typeof body.id === 'string' ? body.id : ''
    const state = bridgeState()
    const allowed = body.answer === 'allowed-once'
    const waiter = state.waiters.get(id)
    state.commands.delete(id)
    if (waiter) {
      const reason = typeof body.message === 'string' && body.message ? body.message : allowed ? 'ok' : 'not-pending'
      waiter({ ok: true, confirmed: allowed, reason })
      log({ evt: 'confirm-ack', id, answer: allowed ? 'allowed-once' : 'failed' })
    } else {
      log({ evt: 'confirm-ack-orphan', id, answer: allowed ? 'allowed-once' : 'failed' })
    }
    respond(res, 200, { ok: true })
  } catch (error) {
    log({ evt: 'confirm-ack-error', message: String(error) })
    respond(res, 500, { ok: false })
  }
}

// These routes must outlive this plugin's own fiber: an update does
// remove_bundle first, then the install step asks for escalation. The approval
// watcher survives that window, so if the confirm route did not, the second
// card's button would receive 405 / "去应用确认". Register stable dispatcher
// routes once on the Host webServer instance, keep them until Host restart, and
// only swap the current module's handlers on later applies.
function ensureConfirmRoutes(ctx) {
  let webServer
  try {
    webServer = ctx.webServer ?? (ctx[ROOT] ?? ctx).get('webServer')
  } catch {
    return
  }
  if (!webServer) return

  let state = globalThis[CONFIRM_ROUTES_KEY]
  if (!state) {
    state = { webServer: null, disposers: [], handlers: {} }
    globalThis[CONFIRM_ROUTES_KEY] = state
  }
  state.handlers.confirm = handleConfirm
  state.handlers.pending = handlePending
  state.handlers.ack = handleAck
  // Cordis 4 的 context 代理每次读取服务都可能返回新的 traced 代理，`webServer`
  // 的引用相等不再成立；改用一个标志确认这三条常驻路由是否已注册过。
  if (state.routesReady && state.cardAuthReady) return

  // DSH 0.3.0-rc.2 起 webServer 对未声明 auth 的路由默认要求登录凭据（Cookie）。
  // 卡片是独立的 PowerShell 进程，只带 x-dsh-notify-token，没有浏览器 Cookie，
  // 旧路由会在进入处理函数前就被 401 拒绝。这里撤掉旧路由并重新注册：
  // confirm 放宽为 anonymous（处理函数自己校验 token），pending / ack 仍由
  // Web 页面带 Cookie 访问，保持 required。
  if (state.routesReady) {
    for (const dispose of state.disposers) {
      try {
        dispose()
      } catch {
        // already removed
      }
    }
    state.disposers = []
    state.routesReady = false
    state.webServer = null
  }

  const dispatcher = (key) => (req, res) => {
    const handler = state.handlers[key]
    if (typeof handler === 'function') handler(req, res)
    else respond(res, 500, { ok: false, error: 'handler' })
  }
  const disposers = []
  try {
    disposers.push(webServer.register({ kind: 'exact', path: CONFIRM_ROUTE, auth: 'anonymous', handler: dispatcher('confirm') }))
    disposers.push(webServer.register({ kind: 'exact', path: CONFIRM_PENDING_ROUTE, auth: 'required', handler: dispatcher('pending') }))
    disposers.push(webServer.register({ kind: 'exact', path: CONFIRM_ACK_ROUTE, auth: 'required', handler: dispatcher('ack') }))
    state.webServer = webServer
    state.disposers = disposers
    state.routesReady = true
    state.cardAuthReady = true
    log({ evt: 'confirm-routes-registered', cardAuth: 'anonymous' })
  } catch (error) {
    // 上一条 build 注册的路由仍在时，注册会以 duplicate 失败；这正说明路由保住了。
    if (/duplicate/i.test(String(error))) {
      state.routesReady = true
      log({ evt: 'confirm-routes-kept' })
    } else {
      log({ evt: 'confirm-route-error', message: String(error) })
    }
  }
}

function sessionTitleOf(context, agent) {
  try {
    const id = agent?.id
    if (!id) return ''
    const sessions = context.get('sessions')
    const titles = context.get('sessionTitle')
    if (!sessions || !titles) {
      log({ evt: 'title-miss', reason: !sessions ? 'no-sessions' : 'no-session-title', id })
      return ''
    }
    const session = sessions.get(id)
    if (!session) {
      log({ evt: 'title-miss', reason: 'no-session', id })
      return ''
    }
    const title = titles.get(session)?.title
    if (typeof title !== 'string') {
      log({ evt: 'title-miss', reason: 'no-snapshot', id })
      return ''
    }
    const text = title.replace(/\s+/g, ' ').trim()
    if (!text) {
      log({ evt: 'title-miss', reason: 'empty', id })
      return ''
    }
    return text.length > 60 ? text.slice(0, 59) + '…' : text
  } catch (error) {
    log({ evt: 'session-title-error', message: String(error) })
    return ''
  }
}

function showCard(settings, key, title, body, agentId, sessionTitle, approval, preformatted = false) {
  const detail = preformatted ? body : sessionTitle ? '会话：' + sessionTitle + '\n' + body : body
  let soundFile = ''
  if (settings.sound && settings.soundPreset === 'custom') soundFile = ensureClip(settings)
  const env = {
    ...process.env,
    DSH_NOTIFY_TITLE: title,
    DSH_NOTIFY_BODY: detail,
    DSH_NOTIFY_MS: String(settings.durationMs),
    DSH_NOTIFY_LOG: CLICK_LOG,
    DSH_NOTIFY_ACCENT: settings.accent,
    DSH_NOTIFY_BG: settings.background,
    DSH_NOTIFY_TEXT: settings.text,
    DSH_NOTIFY_WIDTH: String(settings.width),
    DSH_NOTIFY_CORNER: settings.corner,
    DSH_NOTIFY_MX: String(settings.marginX),
    DSH_NOTIFY_MY: String(settings.marginY),
    DSH_NOTIFY_OPACITY: String(settings.opacity),
    DSH_NOTIFY_SOUND: settings.sound ? '1' : '0',
    DSH_NOTIFY_SOUND_FILE: soundFile,
    DSH_NOTIFY_STYLE: settings.style,
    DSH_NOTIFY_RADIUS: String(settings.radius),
    DSH_NOTIFY_ANIM_MS: String(settings.animationMs),
    DSH_NOTIFY_LABEL_ALLOW: LABELS.allow,
    DSH_NOTIFY_LABEL_WORKING: LABELS.working,
    DSH_NOTIFY_LABEL_ALLOWED: LABELS.allowed,
    DSH_NOTIFY_LABEL_FAIL: LABELS.fail,
  }
  if (approval && settings.approvalButton) {
    env.DSH_NOTIFY_APPROVAL = '1'
    env.DSH_NOTIFY_CONFIRM_URL = approval.url
    env.DSH_NOTIFY_TOKEN = approval.token
    env.DSH_NOTIFY_APPROVAL_ID = approval.id
  }
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT],
    {
      windowsHide: true,
      stdio: 'ignore',
      env,
    },
  )
  child.on('error', (error) => log({ evt: 'spawn-error', message: String(error) }))
  child.on('exit', (code) => log({ evt: 'exit', key, code }))
  child.unref()
  log({ evt: 'shown', key, agentId, sessionTitle: sessionTitle || undefined, approval: approval?.id })
}

const WATCHER_KEY = Symbol.for('dsh-desktop-notify.approval-watcher')

// Approvals must stay notifiable while this plugin itself is uninstalled during
// an update: the install step asks for escalation only after remove_bundle has
// unloaded this fiber. Register the audit listener on the root context, so it
// lives for the whole Host process; a later apply only refreshes its config.
//
// The root listener from an older build cannot be removed. This build registers
// one prepended trampoline that calls the CURRENT watcher.handler, and stamps
// recentAt, so after an upgrade the new handler runs first and the old handler
// skips the event. Future upgrades replace watcher.handler without registering
// another listener.
function ensureApprovalWatcher(ctx, config) {
  const root = ctx[ROOT] ?? ctx
  let watcher = globalThis[WATCHER_KEY]
  if (!watcher) {
    watcher = { config, recentAt: 0, impl: 0, handler: null }
    globalThis[WATCHER_KEY] = watcher
  }
  watcher.config = config
  watcher.handler = buildApprovalHandler(root, watcher)
  if (watcher.trampoline) return
  watcher.trampoline = true
  watcher.impl = 2
  root.on('session/event', (session, event) => {
    try {
      const handler = watcher.handler
      if (handler) handler(session, event)
    } catch (error) {
      log({ evt: 'approval-error', message: String(error) })
    }
  }, { prepend: true })
}

function buildApprovalHandler(root, watcher) {
  return (session, event) => {
    if (event?.type === 'approval/decided') {
      const decidedId = typeof event.data?.id === 'string' ? event.data.id : ''
      if (decidedId) bridgeState().approvals.delete(decidedId)
      return
    }
    if (!watcher.config?.onApproval || event?.type !== 'approval/asked') return
    if (root.get('approval')?.overrideOf?.(session) === 'never') return
    const now = Date.now()
    if (now - watcher.recentAt < 1500) return
    watcher.recentAt = now
    const tool = typeof event.data?.toolName === 'string' ? event.data.toolName : ''
    const agentId = session?.id
    const callId = typeof event.data?.callId === 'string' ? event.data.callId : undefined
    const approvalId = typeof event.data?.id === 'string' ? event.data.id : ''
    const sessionTitle = sessionTitleOf(root, { id: agentId })
    const settings = loadSettings(watcher.config)
    const bridge = bridgeState()
    let approval
    if (approvalId) {
      rememberApproval({ id: approvalId, sessionId: agentId, toolName: tool, callId })
      let origin = ''
      try {
        origin = String(root.get('webServer')?.getOrigin?.() ?? '').replace(/\/+$/, '')
      } catch {
        origin = ''
      }
      if (origin) {
        approval = {
          id: approvalId,
          url: origin + CONFIRM_ROUTE,
          token: bridge.token,
        }
      }
    }
    log({ evt: 'approval-asked', handler: 7, agentId, tool, approvalId })
    const action = tool ? `「${tool}」在等授权。` : '有个操作在等授权。'
    showCard(
      settings,
      'approval',
      'DSH · 需要你确认',
      sessionTitle ? action + '\n会话：' + sessionTitle : action,
      agentId,
      sessionTitle,
      approval,
      true,
    )
  }
}

export function apply(ctx, rawConfig = {}) {
  const config = {
    onTurnEnd: true,
    onQuestion: true,
    onApproval: true,
    onError: true,
    onStartup: false,
    ...rawConfig,
  }
  let settings = loadSettings(config)

  let recentKey = ''
  let recentAt = 0

  // DSH 0.3 起 `ctx.agents` 不再提供 roots()（0.2.3-alpha.4 把 agent 创建与启动器身份
  // 迁到 ctx.agents，根 agent 登记表随之消失）。根会话改由会话头判定：没有 parentSession、
  // delegationDepth 为 0 的会话就是启动器直接开的会话，subagent 的会话两者都不是。
  function rootSessions() {
    const sessions = ctx.get('sessions')
    if (!sessions?.list) return undefined
    return sessions.list().filter((session) => {
      const header = session?.header
      if (!header) return false
      return !header.parentSession && !(header.delegationDepth > 0)
    })
  }

  // A settings preview has no agent of its own, so pick the newest live root
  // session that already has a title; fall back to the first live root.
  function pickPreviewAgent() {
    try {
      const roots = rootSessions()
      const titles = ctx.get('sessionTitle')
      if (!Array.isArray(roots) || roots.length === 0) return undefined
      if (titles?.get) {
        for (let index = roots.length - 1; index >= 0; index -= 1) {
          if (titles.get(roots[index])?.title) return { id: roots[index].id }
        }
      }
      return roots[0]
    } catch (error) {
      log({ evt: 'preview-agent-error', message: String(error) })
      return undefined
    }
  }

  function show(key, title, body, agent, activeSettings = settings) {
    const now = Date.now()
    if (key === recentKey && now - recentAt < 1500) return
    recentKey = key
    recentAt = now
    try {
      showCard(activeSettings, key, title, body, agent?.id, sessionTitleOf(ctx, agent))
    } catch (error) {
      log({ evt: 'show-error', message: String(error) })
    }
  }

  function isRootAgent(agent) {
    try {
      const roots = rootSessions()
      if (Array.isArray(roots)) {
        const id = agent?.id
        return Boolean(id) && roots.some((session) => session?.id === id)
      }
    } catch {
      // fall through
    }
    return true
  }

  ctx.on('agent/status', (payload) => {
    try {
      if (payload?.status !== 'idle' || !config.onTurnEnd || !isRootAgent(payload?.agent)) return
      show('idle', 'DSH · 本轮完成', '会话已空闲，切回去看看。', payload.agent)
    } catch {
      // ignore
    }
  })

  ctx.on('agent/error', (payload) => {
    try {
      if (!config.onError || !isRootAgent(payload?.agent)) return
      show('error', 'DSH · 出错了', '有一个 agent 步骤失败。', payload.agent)
    } catch {
      // ignore
    }
  })

  // The Web question answerer is a terminal waterfall listener. Registered in
  // normal order this plugin would never run, so prepend and delegate with next().
  ctx.on(
    'user-questions/request',
    async (request, next) => {
      try {
        if (config.onQuestion) show('question', 'DSH · 需要你回答', '有个问题在等你。', request?.agent)
      } catch {
        // ignore
      }
      return typeof next === 'function' ? next() : undefined
    },
    { prepend: true },
  )

  // Approvals are observed by a process-lifetime watcher (see
  // ensureApprovalWatcher): it must survive this plugin's own remove/install
  // window, which is exactly when the second escalation prompt arrives.
  ensureApprovalWatcher(ctx, config)

  async function handleConfig(req, res) {
    try {
      if (req.method === 'GET') {
        respond(res, 200, settings)
        return
      }
      if (req.method === 'POST') {
        const body = await readJson(req)
        if (body.action === 'test') {
          const agent = pickPreviewAgent()
          const preview = sanitize(body.settings, settings)
          log({ evt: 'test-preview', settings: preview })
          show('test', 'DSH · 测试通知', '这是当前设置的效果预览。', agent, preview)
          respond(res, 200, { ok: true })
          return
        }
        settings = sanitize(body.settings, settings)
        saveSettings(settings)
        log({ evt: 'settings-saved', settings })
        respond(res, 200, settings)
        return
      }
      respond(res, 405, { error: 'method' })
    } catch (error) {
      log({ evt: 'route-error', message: String(error) })
      respond(res, 500, { error: 'internal' })
    }
  }

  try {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: ROUTE, handler: handleConfig }))
  } catch (error) {
    log({ evt: 'route-register-error', message: String(error) })
  }
  try {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: SOUND_ROUTE, handler: handleSound }))
  } catch (error) {
    log({ evt: 'route-register-error', message: String(error) })
  }
  ensureConfirmRoutes(ctx)

  log({ evt: 'apply', version: 7, build: BUILD, route: ROUTE })
  if (config.onStartup) show('startup', 'DSH · 通知已就绪', '插件已加载，点击可以切回会话。')
}
