/**
 * HTTP server: dashboard (/), JSON API (/api/…), Claude connector (/mcp).
 *
 * Access
 *   • Bearer REPORT_API_KEY      – API and /mcp (scripts, Claude)
 *   • Basic DASHBOARD_USER/PASS  – dashboard and API in the browser
 *   • TRUST_PROXY_AUTH=true      – the intranet's proxy already logged the
 *                                  user in; dashboard and API are open to it
 *   • /mcp/<REPORT_API_KEY>      – for Claude connectors that cannot send a header
 *   • Intranet tile (SSO)        – reports.manage edits, reports.view reads (src/sso.js)
 * Without any of these configured, only requests from this machine are served.
 */
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { config } from './config.js'
import * as service from './service.js'
import { InputError } from './service.js'
import { buildReports, emailLogo, renderCombinedHtml, renderHtml, reportOpts, sendReport } from './email.js'
import * as reportAdmin from './report-admin.js'
import { SECTIONS } from './settings.js'
import { describeSchedule, startScheduler } from './scheduler.js'
import { createMcpServer } from './mcp/tools.js'
import { getDb } from './db.js'
import { breakdownAvailable, breakdownTask } from './breakdown.js'
import { exchangeTicket, launchUrl, makeSession, readSession, sameOrigin, sessionCookie, ssoConfigured } from './sso.js'
import { ALL, listPeople, permsFor, recordSignIn, updatePerson } from './people.js'
import * as files from './files.js'
import * as recap from './recap.js'
import * as office from './office.js'

const DASHBOARD = readFileSync(new URL('./web/dashboard.html', import.meta.url), 'utf8')
// Public: the logo has to load without a login (e-mail clients, login prompt)
const ASSETS = {
  '/recap-doodle.gif': readFileSync(new URL('./web/recap-doodle.gif', import.meta.url)),
  '/logo.png': readFileSync(new URL('./web/logo.png', import.meta.url)),
  '/logo-light.png': readFileSync(new URL('./web/logo-light.png', import.meta.url)),
  '/logo-betonga.png': readFileSync(new URL('./web/logo-betonga.png', import.meta.url)),
  '/logo-betonga-light.png': readFileSync(new URL('./web/logo-betonga-light.png', import.meta.url)),
  '/logo-betonga.svg': readFileSync(new URL('./web/logo-betonga.svg', import.meta.url)),
}
// The agent office: owners only. Its 3D library and fonts are served from here, not from other sites
const OFFICE = readFileSync(new URL('./web/office.html', import.meta.url), 'utf8')
const OFFICE_ASSETS = Object.fromEntries(['three.min.js', 'OrbitControls.js', 'RoundedBoxGeometry.js', 'bebas.woff2', 'manrope.woff2']
  .map((f) => [`/office-assets/${f}`, readFileSync(new URL(`./web/office-assets/${f}`, import.meta.url))]))
const backend = {
  ...service, ...reportAdmin, sendReport,
  getOffice: office.getOffice, saveOfficeWorker: office.saveOfficeWorker, saveOfficeTask: office.saveOfficeTask, saveOfficeHandbook: office.saveOfficeHandbook,
  getRecap: (o) => ({ ...recap.buildRecap(o), default_to: recap.recapRecipients(), last: recap.lastRecap(o.company && o.company !== 'all' ? o.company : '') }),
  sendRecap: recap.sendRecap,
}

/** Report options from a query string: period, date|week, start, end, sections (comma list), tasks_only */
const reportQuery = (q) => ({
  ...reportOpts({ period: q.period, start: q.start, end: q.end, tasks_only: q.tasks_only === 'true' || q.tasks_only === '1' }),
  sections: q.sections ? q.sections.split(',').filter(Boolean) : undefined,
})
const reportFromQuery = (q, company = q.company) => service.buildReport(q.date ?? q.week, company, reportQuery(q))

/** E-mail preview; dates=a,b puts several periods into one e-mail, in that order */
async function previewHtml(q) {
  const dates = (q.dates ?? '').split(',').filter(Boolean)
  if (dates.length > 1) {
    const reports = await buildReports(dates.slice(0, 6), q.company || 'wattstone', reportQuery(q))
    return renderCombinedHtml(reports, { logoSrc: emailLogo(reports[0].company) })
  }
  const report = await reportFromQuery(q, q.company || 'wattstone')
  return renderHtml(report, { logoSrc: emailLogo(report.company) })
}

const isEmailList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.includes('@'))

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

const PERM_TEXT = {
  comment: 'write comments', create: 'create projects', edit: 'edit projects', files: 'upload files',
  delete: 'delete', report: 'manage reports', people: 'manage people',
}

/**
 * The permission a signed-in member needs for a request (null: anyone who may open the workspace).
 * Own comments and files only need comment / files; other people's need delete.
 * Anything not listed is for owners only.
 */
function required(m, p, session) {
  if (p === '/office' || p.startsWith('/api/office')) return 'people' // the agent office is for owners
  if (m === 'GET' || m === 'HEAD') return p.startsWith('/api/people') ? 'people' : null
  if (p === '/api/tasks' || p === '/api/breakdown') return 'create'
  if (/^\/api\/tasks\/\d+\/comments$/.test(p)) return 'comment'
  if (/^\/api\/tasks\/\d+\/files$/.test(p)) return 'files'
  if (/^\/api\/tasks\/\d+\/subtasks$/.test(p)) return 'edit'
  if (/^\/api\/(tasks|subtasks)\/\d+$/.test(p)) return m === 'DELETE' ? 'delete' : 'edit'
  const comment = p.match(/^\/api\/comments\/(\d+)$/)
  if (comment) {
    const c = getDb().prepare('SELECT author_id FROM comments WHERE id = ?').get(Number(comment[1]))
    return c && c.author_id === session.id ? 'comment' : 'delete'
  }
  const file = p.match(/^\/api\/files\/(\d+)$/)
  if (file) {
    const f = getDb().prepare('SELECT uploader_id FROM files WHERE id = ?').get(Number(file[1]))
    return f && f.uploader_id === session.id ? 'files' : 'delete'
  }
  if (p === '/api/recap/preview') return null
  if (p === '/api/recap/send') return 'report'
  if (p.startsWith('/api/report') || /^\/api\/(updates|costs)(\/|$)/.test(p)) return 'report'
  return 'people'
}

/** The dashboard with the person's permissions as classes, so it hides what they cannot do */
function dashboardFor(session, perms) {
  if (!session) return DASHBOARD
  const cls = [session.role === 'owner' ? 'owner' : 'member', ...perms.map((x) => `can-${x}`)]
  if (!perms.length) cls.push('readonly')
  return DASHBOARD.replace('<body data-theme="neutral">', `<body data-theme="neutral" class="${cls.join(' ')}">`)
}

async function readRaw(req, max) {
  if (Number(req.headers['content-length'] || 0) > max) throw new InputError('Files can be at most 20 MB')
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) throw new InputError('Files can be at most 20 MB')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function sendFile(res, id) {
  const { file, bytes, inline } = files.readFile(id)
  res.writeHead(200, {
    'Content-Type': file.mime,
    'Content-Length': bytes.length,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    // PDFs open in the browser's own viewer, which a sandbox would break; everything else is sandboxed
    ...(file.mime === 'application/pdf' ? {} : { 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'" }),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  })
  res.end(bytes)
}

async function route(req, res) {
  const url = new URL(req.url, 'http://x')
  const p = url.pathname.replace(/\/$/, '') || '/'
  const q = Object.fromEntries(url.searchParams)

  if (p === '/health') return send(res, 200, { ok: true })
  if (req.method === 'GET' && ASSETS[p]) {
    res.writeHead(200, { 'Content-Type': p.endsWith('.svg') ? 'image/svg+xml' : p.endsWith('.gif') ? 'image/gif' : 'image/png', 'Cache-Control': 'public, max-age=86400' })
    return res.end(ASSETS[p])
  }

  if (req.method === 'GET' && Object.hasOwn(OFFICE_ASSETS, p)) {
    res.writeHead(200, { 'Content-Type': p.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'font/woff2', 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' })
    return res.end(OFFICE_ASSETS[p])
  }

  // Read-only view for the boss: /view/<VIEW_TOKEN>/…, GET only, no login
  const view = url.pathname.match(/^\/view\/([^/]+)(\/.*)?$/)
  if (view) {
    if (!config.viewToken || !safeEqual(view[1], config.viewToken)) return send(res, 404, { error: 'Not found' })
    if (!view[2]) { res.writeHead(302, { Location: `${url.pathname}/${url.search}` }); return res.end() }
    if (req.method !== 'GET') return send(res, 403, { error: 'This is a read-only link' })
    return routeReadOnly(view[2].replace(/\/$/, '') || '/', q, res)
  }

  // Sign-in from the intranet tile
  const callback = p.match(/^\/api\/auth\/(wattstone|betonga)\/callback$/)
  if (callback && req.method === 'GET') {
    try {
      const user = await exchangeTicket(q.ticket)
      const person = recordSignIn({ ...user, owner: user.role === 'owner' })
      if (person.blocked && !person.owner) {
        return send(res, 403, page('No access', 'The owner of this workspace has turned off your access. Ask them to turn it on again on the People page.'), 'text/html; charset=utf-8')
      }
      res.writeHead(302, { Location: '/', 'Set-Cookie': sessionCookie(makeSession(user)), 'Cache-Control': 'no-store' })
      return res.end()
    } catch (e) {
      return send(res, e.status || 502, page('Sign-in failed', e.status ? e.message : 'The intranet could not be reached. Please try again.'), 'text/html; charset=utf-8')
    }
  }
  if (p === '/logout') {
    res.writeHead(302, { Location: ssoConfigured() ? config.intranet.url : '/', 'Set-Cookie': sessionCookie('', 0) })
    return res.end()
  }

  const mcpMatch = p.match(/^\/mcp(?:\/([^/]+))?$/)
  if (mcpMatch) {
    const auth = authenticate(req, { mcp: true, mcpPathKey: mcpMatch[1] })
    if (!auth.ok) return send(res, 401, { error: 'Unauthorized' })
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST (stateless MCP)' })
    return handleMcp(req, res, await readBody(req))
  }

  const session = readSession(req.headers.cookie)
  // What this person may do; API key, dashboard password, proxy and Claude: everything
  const perms = session ? permsFor(session) : ALL
  if (session && !perms) {
    res.setHeader('Set-Cookie', sessionCookie('', 0))
    return p === '/' ? send(res, 403, page('No access', 'The owner of this workspace has turned off your access.'), 'text/html; charset=utf-8')
      : send(res, 403, { error: 'Your access to this workspace was turned off' })
  }
  if (session && req.method !== 'GET' && !sameOrigin(req)) return send(res, 403, { error: 'Cross-site request blocked' })
  if (session) {
    const need = required(req.method, p, session)
    if (need && !perms.includes(need) && p === '/office') return send(res, 403, page('No access', 'Only owners of this workspace can open the agent office.'), 'text/html; charset=utf-8')
    if (need && !perms.includes(need)) return send(res, 403, { error: `You are not allowed to do this (${PERM_TEXT[need]}). Ask the owner of the workspace.` })
  }

  const auth = session ? { ok: true, source: 'web' } : authenticate(req)
  if (!auth.ok && ssoConfigured() && req.method === 'GET' && p === '/' && !req.headers.authorization) {
    res.writeHead(302, { Location: launchUrl() })
    return res.end()
  }
  if (!auth.ok) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Report", charset="UTF-8"')
    return send(res, 401, { error: 'Unauthorized' })
  }
  const src = auth.source
  const m = req.method

  if (m === 'GET' && (p === '/' || p === '/embed')) return send(res, 200, dashboardFor(session, perms), 'text/html; charset=utf-8')
  if (m === 'GET' && p === '/preview') {
    return send(res, 200, await previewHtml(q), 'text/html; charset=utf-8')
  }

  // "What's going on" recap for the boss (last N days, sent by hand)
  if (m === 'GET' && p === '/api/recap') {
    return send(res, 200, { ...recap.buildRecap(recapQuery(q)), default_to: recap.recapRecipients(), last: recap.lastRecap(q.company && q.company !== 'all' ? q.company : '') })
  }
  if (m === 'GET' && p === '/recap/preview') return send(res, 200, recap.renderRecapHtml(recap.buildRecap(recapQuery(q)), { doodleSrc: '/recap-doodle.gif' }), 'text/html; charset=utf-8')
  if (m === 'POST' && p === '/api/recap/preview') {
    const r = recap.buildRecap(await readBody(req))
    return send(res, 200, { subject: recap.recapSubject(r), html: recap.renderRecapHtml(r, { doodleSrc: '/recap-doodle.gif' }), stats: r.stats, period: r.period })
  }
  if (m === 'POST' && p === '/api/recap/send') return send(res, 200, await recap.sendRecap(await readBody(req)))
  if (m === 'GET' && p === '/api/recaps') return send(res, 200, recap.sentRecaps())

  if (m === 'GET' && p === '/api/report') return send(res, 200, await reportFromQuery(q))
  if (m === 'GET' && p === '/api/sections') return send(res, 200, SECTIONS)
  if (m === 'POST' && p === '/api/report/build') {
    // Like GET /api/report, with highlights, intro and task_ids that don't fit a query string (used by the stdio bridge)
    const { company, date, week, from, to, start, end, ...o } = await readBody(req)
    return send(res, 200, await service.buildReport(date ?? week, company, { ...o, from: from ?? start, to: to ?? end }))
  }
  if (m === 'POST' && p === '/api/report/send') {
    const { company, week, date, to, ...rest } = await readBody(req)
    if (to !== undefined && !isEmailList(to)) throw new InputError('to must be a list of e-mail addresses')
    if (rest.dates !== undefined && !(Array.isArray(rest.dates) && rest.dates.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))) throw new InputError('dates must be a list of YYYY-MM-DD dates')
    return send(res, 200, await sendReport({ ...rest, company, date: date ?? week, to, kind: 'manual' }))
  }
  const rs = p.match(/^\/api\/report-settings\/([a-z]+)$/)
  if (rs && m === 'GET') return send(res, 200, reportAdmin.getReportSettings(rs[1]))
  if (rs && m === 'PUT') return send(res, 200, reportAdmin.updateReportSettings(rs[1], await readBody(req)))
  if (m === 'GET' && p === '/api/report-plan') return send(res, 200, reportAdmin.getReportPlan({ company: q.company, period: q.period, date: q.date }))
  if (m === 'PUT' && p === '/api/report-plan') return send(res, 200, reportAdmin.planReport(await readBody(req), src))
  if (m === 'GET' && p === '/api/reports') return send(res, 200, service.sentReports())
  if (m === 'GET' && p === '/api/status') {
    return send(res, 200, {
      reports: Object.fromEntries(Object.entries(config.reports).map(([id, r]) => {
        const st = reportAdmin.getReportSettings(id)
        return [id, { name: r.name, recipients: st.recipients, cc: st.cc, schedule: describeSchedule(id) }]
      })),
      schedule: config.schedule, timeZone: config.timeZone,
      smtp: Boolean(config.smtp.host), mcpUrl: `${config.publicUrl}/mcp`, breakdown: breakdownAvailable(),
      viewUrl: config.viewToken ? `${config.publicUrl}/view/${config.viewToken}/` : null,
      user: session && { ...session, perms },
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

  // People and what they may do (owners only, checked above)
  if (m === 'GET' && p === '/api/people') return send(res, 200, listPeople())
  const person = p.match(/^\/api\/people\/([^/]+)$/)
  if (person && m === 'PUT') return send(res, 200, updatePerson(decodeURIComponent(person[1]), await readBody(req)))

  // Agent office (owners only, checked above)
  if (m === 'GET' && p === '/office') return send(res, 200, OFFICE, 'text/html; charset=utf-8')
  if (m === 'GET' && p === '/api/office') return send(res, 200, office.getOffice())
  const desk = p.match(/^\/api\/office\/(workers|tasks|meta)\/([\w-]+)$/)
  if (desk && (m === 'PUT' || m === 'PATCH')) return send(res, 200, office.putOffice(desk[1], desk[2], await readBody(req), { merge: m === 'PATCH' }))
  if (desk && m === 'DELETE') return send(res, 200, office.deleteOffice(desk[1], desk[2]))
  if (m === 'POST' && p === '/api/office/save') {
    // Add-or-change by id, as the Claude tools do it (used by the stdio bridge)
    const { kind, ...input } = await readBody(req)
    const save = { worker: office.saveOfficeWorker, task: office.saveOfficeTask, handbook: office.saveOfficeHandbook }
    if (!Object.hasOwn(save, String(kind))) throw new InputError('kind must be worker, task or handbook')
    return send(res, 200, save[kind](input))
  }

  // Files on projects: the body is the file itself, its name in X-Filename
  const taskFiles = p.match(/^\/api\/tasks\/(\d+)\/files$/)
  if (taskFiles && m === 'GET') return send(res, 200, files.listFiles(service.getTask(taskFiles[1]).id))
  if (taskFiles && m === 'POST') {
    const bytes = await readRaw(req, files.MAX_SIZE)
    return send(res, 201, files.addFile(taskFiles[1], {
      name: req.headers['x-filename'], bytes, source: src,
      uploadedBy: session?.name ?? (src === 'claude' ? 'Claude' : src === 'api' ? 'API' : 'Dashboard'), uploaderId: session?.id ?? '',
    }))
  }
  const fileId = p.match(/^\/api\/files\/(\d+)$/)
  if (fileId && m === 'GET') return sendFile(res, fileId[1])
  if (fileId && m === 'DELETE') return send(res, 200, files.deleteFile(fileId[1]))
  if (m === 'GET' && p === '/api/updates') return send(res, 200, service.listUpdates({ week: q.week, company: q.company }))
  if (m === 'POST' && p === '/api/updates') return send(res, 201, service.addUpdate(await readBody(req), src))
  if (m === 'GET' && p === '/api/costs') return send(res, 200, service.listCosts({ week: q.week, company: q.company }))
  if (m === 'POST' && p === '/api/costs') return send(res, 201, service.addCost(await readBody(req), src))

  const sub = p.match(SUB)
  if (sub && m === 'POST') {
    const [, id, kind] = sub
    const body = await readBody(req)
    if (kind === 'subtasks') return send(res, 201, service.addSubtasks(id, body.subtasks ?? (body.title ? [body] : []), { position: body.position, source: src }))
    return send(res, 201, service.addComment(id, session ? { ...body, author: session.name, author_id: session.id } : body, src))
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
        tasks: (x) => { service.getTask(x); files.deleteTaskFiles(x); return service.deleteTask(x) }, updates: service.deleteUpdate, costs: service.deleteCost,
        subtasks: (x) => service.deleteSubtask(x, src), comments: service.deleteComment,
      }[kind]
      return send(res, 200, del(id))
    }
  }
  return send(res, 404, { error: 'Not found' })
}

/** Recap options from a query string */
const recapQuery = (q) => ({
  company: q.company, days: q.days, from: q.from, to: q.to, since_last: q.since_last === 'true',
  intro: q.intro, next: q.next, task_ids: q.task_ids ? q.task_ids.split(',').map(Number) : undefined,
})

const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
function page(title, text) {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1b1b1b"><h1 style="font-size:1.3rem">${esc(title)}</h1><p>${esc(text)}</p>${ssoConfigured() ? `<p><a href="${esc(config.intranet.url)}">Back to the intranet</a></p>` : ''}</body>`
}

const READONLY_DASHBOARD = DASHBOARD.replace('<body data-theme="neutral">', '<body data-theme="neutral" class="readonly">')

async function routeReadOnly(p, q, res, session = null) {
  if (ASSETS[p]) {
    res.writeHead(200, { 'Content-Type': p.endsWith('.svg') ? 'image/svg+xml' : p.endsWith('.gif') ? 'image/gif' : 'image/png', 'Cache-Control': 'public, max-age=86400' })
    return res.end(ASSETS[p])
  }
  if (p === '/') return send(res, 200, READONLY_DASHBOARD, 'text/html; charset=utf-8')
  if (p === '/preview') {
    return send(res, 200, await previewHtml(q), 'text/html; charset=utf-8')
  }
  if (p === '/api/report') return send(res, 200, await reportFromQuery(q))
  if (p === '/api/sections') return send(res, 200, SECTIONS)
  const fileId = p.match(/^\/api\/files\/(\d+)$/)
  if (fileId) return sendFile(res, fileId[1])
  if (p === '/api/catalog') return send(res, 200, service.catalog())
  if (p === '/api/tasks') return send(res, 200, service.listTasks({ company: q.company, withComments: q.comments === 'true' }))
  if (p === '/api/status') {
    return send(res, 200, {
      readOnly: true, user: session, schedule: config.schedule, smtp: Boolean(config.smtp.host), breakdown: false,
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
