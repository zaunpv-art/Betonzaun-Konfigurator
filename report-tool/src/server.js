/**
 * HTTP server: dashboard (/), JSON API (/api/…), Claude connector (/mcp).
 *
 * Access
 *   • Bearer REPORT_API_KEY      – API and /mcp (scripts, Claude)
 *   • Basic DASHBOARD_USER/PASS  – dashboard and API in the browser
 *   • TRUST_PROXY_AUTH=true      – the intranet's proxy already logged the
 *                                  user in; dashboard and API are open to it
 *   • /mcp/<REPORT_API_KEY>      – for Claude connectors that cannot send a header
 * Without any of these configured, only requests from this machine are served.
 */
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { config } from './config.js'
import * as service from './service.js'
import { InputError } from './service.js'
import { emailLogo, renderHtml, sendReport } from './email.js'
import { startScheduler } from './scheduler.js'
import { createMcpServer } from './mcp/tools.js'
import { getDb } from './db.js'
import { breakdownAvailable, breakdownTask } from './breakdown.js'

const DASHBOARD = readFileSync(new URL('./web/dashboard.html', import.meta.url), 'utf8')
// Public: the logo has to load without a login (e-mail clients, login prompt)
const ASSETS = {
  '/logo.png': readFileSync(new URL('./web/logo.png', import.meta.url)),
  '/logo-light.png': readFileSync(new URL('./web/logo-light.png', import.meta.url)),
  '/logo-betonga.png': readFileSync(new URL('./web/logo-betonga.png', import.meta.url)),
  '/logo-betonga-light.png': readFileSync(new URL('./web/logo-betonga-light.png', import.meta.url)),
  '/logo-betonga.svg': readFileSync(new URL('./web/logo-betonga.svg', import.meta.url)),
}
const backend = { ...service, sendReport }

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}

const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)

/** → { ok, source } */
function authenticate(req, { mcp = false, mcpPathKey = null } = {}) {
  const auth = req.headers.authorization || ''
  const claudeHeader = req.headers['x-report-source'] === 'claude'
  if (config.apiKey) {
    if (auth.startsWith('Bearer ') && safeEqual(auth.slice(7), config.apiKey)) return { ok: true, source: mcp || claudeHeader ? 'claude' : 'api' }
    if (mcpPathKey && safeEqual(mcpPathKey, config.apiKey)) return { ok: true, source: 'claude' }
  }
  if (mcp) return { ok: !config.apiKey && isLoopback(req), source: 'claude' }
  if (config.dashboardPass && auth.startsWith('Basic ')) {
    const [user, ...pass] = Buffer.from(auth.slice(6), 'base64').toString().split(':')
    if (safeEqual(user, config.dashboardUser) && safeEqual(pass.join(':'), config.dashboardPass)) return { ok: true, source: 'web' }
  }
  if (config.trustProxyAuth) return { ok: true, source: 'web' }
  if (!config.apiKey && !config.dashboardPass && isLoopback(req)) return { ok: true, source: 'web' }
  return { ok: false }
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body)
}

async function readBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1_000_000) throw new InputError('Request body too large')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new InputError('Body must be JSON')
  }
}

async function handleMcp(req, res, body) {
  // Stateless: a fresh server + transport per request
  const server = createMcpServer(backend)
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  res.on('close', () => { transport.close(); server.close() })
  await server.connect(transport)
  await transport.handleRequest(req, res, body)
}

const ID = /^\/api\/(tasks|updates|costs|subtasks|comments)\/(\d+)$/
const SUB = /^\/api\/tasks\/(\d+)\/(subtasks|comments)$/

async function route(req, res) {
  const url = new URL(req.url, 'http://x')
  const p = url.pathname.replace(/\/$/, '') || '/'
  const q = Object.fromEntries(url.searchParams)

  if (p === '/health') return send(res, 200, { ok: true })
  if (req.method === 'GET' && ASSETS[p]) {
    res.writeHead(200, { 'Content-Type': p.endsWith('.svg') ? 'image/svg+xml' : 'image/png', 'Cache-Control': 'public, max-age=86400' })
    return res.end(ASSETS[p])
  }

  // Read-only view for the boss: /view/<VIEW_TOKEN>/…, GET only, no login
  const view = url.pathname.match(/^\/view\/([^/]+)(\/.*)?$/)
  if (view) {
    if (!config.viewToken || !safeEqual(view[1], config.viewToken)) return send(res, 404, { error: 'Not found' })
    if (!view[2]) { res.writeHead(302, { Location: `${url.pathname}/${url.search}` }); return res.end() }
    if (req.method !== 'GET') return send(res, 403, { error: 'This is a read-only link' })
    return routeReadOnly(view[2].replace(/\/$/, '') || '/', q, res)
  }

  const mcpMatch = p.match(/^\/mcp(?:\/([^/]+))?$/)
  if (mcpMatch) {
    const auth = authenticate(req, { mcp: true, mcpPathKey: mcpMatch[1] })
    if (!auth.ok) return send(res, 401, { error: 'Unauthorized' })
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST (stateless MCP)' })
    return handleMcp(req, res, await readBody(req))
  }

  const auth = authenticate(req)
  if (!auth.ok) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Report", charset="UTF-8"')
    return send(res, 401, { error: 'Unauthorized' })
  }
  const src = auth.source
  const m = req.method

  if (m === 'GET' && (p === '/' || p === '/embed')) return send(res, 200, DASHBOARD, 'text/html; charset=utf-8')
  if (m === 'GET' && p === '/preview') {
    const report = await service.buildReport(q.week, q.company || 'wattstone')
    return send(res, 200, renderHtml(report, { logoSrc: emailLogo(report.company) }), 'text/html; charset=utf-8')
  }

  if (m === 'GET' && p === '/api/report') return send(res, 200, await service.buildReport(q.week, q.company))
  if (m === 'POST' && p === '/api/report/send') {
    const body = await readBody(req)
    if (body.to !== undefined && !(Array.isArray(body.to) && body.to.every((x) => typeof x === 'string' && x.includes('@')))) {
      throw new InputError('to must be a list of e-mail addresses')
    }
    return send(res, 200, await sendReport({ company: body.company, week: body.week, to: body.to }))
  }
  if (m === 'GET' && p === '/api/reports') return send(res, 200, service.sentReports())
  if (m === 'GET' && p === '/api/status') {
    return send(res, 200, {
      reports: Object.fromEntries(Object.entries(config.reports).map(([id, r]) => [id, { name: r.name, recipients: r.recipients, cc: r.cc }])),
      schedule: config.schedule, timeZone: config.timeZone,
      smtp: Boolean(config.smtp.host), mcpUrl: `${config.publicUrl}/mcp`, breakdown: breakdownAvailable(),
      viewUrl: config.viewToken ? `${config.publicUrl}/view/${config.viewToken}/` : null,
    })
  }
  if (m === 'GET' && p === '/api/catalog') return send(res, 200, service.catalog())
  if (m === 'POST' && p === '/api/breakdown') {
    const body = await readBody(req)
    if (!String(body.title ?? '').trim()) throw new InputError('title is required')
    return send(res, 200, await breakdownTask({ title: String(body.title).slice(0, 300), description: String(body.description ?? '').slice(0, 3000), company: body.company }))
  }

  if (m === 'GET' && p === '/api/tasks') {
    return send(res, 200, service.listTasks({
      status: q.status, owner: q.owner, company: q.company, topic: q.topic,
      includeDone: q.include_done !== 'false', withComments: q.comments === 'true',
    }))
  }
  if (m === 'POST' && p === '/api/tasks') return send(res, 201, service.createTask(await readBody(req), src))
  if (m === 'GET' && p === '/api/updates') return send(res, 200, service.listUpdates({ week: q.week, company: q.company }))
  if (m === 'POST' && p === '/api/updates') return send(res, 201, service.addUpdate(await readBody(req), src))
  if (m === 'GET' && p === '/api/costs') return send(res, 200, service.listCosts({ week: q.week, company: q.company }))
  if (m === 'POST' && p === '/api/costs') return send(res, 201, service.addCost(await readBody(req), src))

  const sub = p.match(SUB)
  if (sub && m === 'POST') {
    const [, id, kind] = sub
    const body = await readBody(req)
    if (kind === 'subtasks') return send(res, 201, service.addSubtasks(id, body.subtasks ?? (body.title ? [body] : []), { position: body.position, source: src }))
    return send(res, 201, service.addComment(id, body, src))
  }

  const idm = p.match(ID)
  if (idm) {
    const [, kind, id] = idm
    if (kind === 'tasks' && m === 'GET') return send(res, 200, service.getTask(id))
    if (kind === 'tasks' && m === 'PATCH') return send(res, 200, service.updateTask(id, await readBody(req), src))
    if (kind === 'subtasks' && m === 'PATCH') return send(res, 200, service.updateSubtask(id, await readBody(req), src))
    if (kind === 'comments' && m === 'PATCH') return send(res, 200, service.updateComment(id, await readBody(req)))
    if (m === 'DELETE') {
      const del = {
        tasks: service.deleteTask, updates: service.deleteUpdate, costs: service.deleteCost,
        subtasks: (x) => service.deleteSubtask(x, src), comments: service.deleteComment,
      }[kind]
      return send(res, 200, del(id))
    }
  }
  return send(res, 404, { error: 'Not found' })
}

const READONLY_DASHBOARD = DASHBOARD.replace('<body data-theme="neutral">', '<body data-theme="neutral" class="readonly">')

async function routeReadOnly(p, q, res) {
  if (ASSETS[p]) {
    res.writeHead(200, { 'Content-Type': p.endsWith('.svg') ? 'image/svg+xml' : 'image/png', 'Cache-Control': 'public, max-age=86400' })
    return res.end(ASSETS[p])
  }
  if (p === '/') return send(res, 200, READONLY_DASHBOARD, 'text/html; charset=utf-8')
  if (p === '/preview') {
    const report = await service.buildReport(q.week, q.company || 'wattstone')
    return send(res, 200, renderHtml(report, { logoSrc: emailLogo(report.company) }), 'text/html; charset=utf-8')
  }
  if (p === '/api/report') return send(res, 200, await service.buildReport(q.week, q.company))
  if (p === '/api/catalog') return send(res, 200, service.catalog())
  if (p === '/api/tasks') return send(res, 200, service.listTasks({ company: q.company, withComments: q.comments === 'true' }))
  if (p === '/api/status') {
    return send(res, 200, {
      readOnly: true, schedule: config.schedule, smtp: Boolean(config.smtp.host), breakdown: false,
      reports: Object.fromEntries(Object.entries(config.reports).map(([id, r]) => [id, { name: r.name, recipients: r.recipients, cc: [] }])),
    })
  }
  return send(res, 404, { error: 'Not found' })
}

export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      await route(req, res)
    } catch (e) {
      if (res.headersSent) return res.end()
      if (e instanceof InputError || /not found/i.test(e.message) || /^Claude /.test(e.message)) {
        return send(res, /not found/i.test(e.message) ? 404 : /^Claude /.test(e.message) ? 503 : 400, { error: e.message })
      }
      console.error(`[${req.method} ${req.url?.split('?')[0]}]`, e)
      send(res, 500, { error: e.message })
    }
  })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  getDb()
  if (!config.apiKey && !config.dashboardPass && !config.trustProxyAuth) {
    console.warn('[auth] no REPORT_API_KEY / DASHBOARD_PASSWORD set – serving requests from localhost only')
  }
  createServer().listen(config.port, () => {
    console.info(`Report tool on ${config.publicUrl} (port ${config.port}) · Claude connector: ${config.publicUrl}/mcp`)
    startScheduler()
  })
}
