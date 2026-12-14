/**
 * Everything the dashboard, the API, the e-mail and Claude (MCP) can do.
 * The HTTP API and the MCP tools are thin wrappers around these functions.
 */
import { getDb, TASK_STATUSES } from './db.js'
import { config } from './config.js'
import { addDays, describeWeek, isDateStr, localDate, makePeriod, previousPeriod, weekStart } from './dates.js'
import { TASK_SECTIONS, getPlan, getSettings, sectionsOk } from './settings.js'
import { shopifyConfigured, fetchShopifySales } from './sources/shopify.js'
import { googleAdsConfigured, fetchGoogleAds } from './sources/googleAds.js'
import { metaConfigured, fetchMetaAds } from './sources/meta.js'
import { channelLabel } from './channels.js'
import { COMPANIES, REPORT_COMPANIES, TOPICS, TEMPLATES, companyLabel, normalizeCompany, topicLabel, topicColor } from './catalog.js'

export { CHANNELS } from './channels.js'

import { InputError } from './errors.js'
export { InputError }

const need = (cond, msg) => { if (!cond) throw new InputError(msg) }
const str = (v, max = 5000) => (v == null ? '' : String(v).slice(0, max).trim())


// ─── Tasks (projects), their steps and comments ─────────────────────────────

const statusOk = (s) => need(TASK_STATUSES.includes(s), `status must be one of ${TASK_STATUSES.join(', ')}`)
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"

function progressOf(task, subtasks) {
  const total = subtasks.length
  const done = subtasks.filter((s) => s.status === 'done').length
  const percent = total ? Math.round((done / total) * 100) : task.status === 'done' ? 100 : 0
  const next = subtasks.find((s) => s.status === 'in_progress') ?? subtasks.find((s) => s.status !== 'done')
  return { done, total, percent, next_step: next?.title ?? null }
}

/** Days until due (negative = overdue); overdue only while not done */
function dueInfo(task, today = localDate()) {
  if (!task.due_date) return { due_in_days: null, overdue: false }
  const days = Math.round((Date.parse(task.due_date + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 864e5)
  return { due_in_days: days, overdue: task.status !== 'done' && days < 0 }
}

/** Links must be web addresses (shown as clickable links to the boss) */
function linkOk(link) {
  const v = str(link, 1000)
  need(!v || /^https?:\/\/\S+$/i.test(v), 'link must start with http:// or https://')
  return v
}

/** A task with its steps, progress and (optionally) comments and history */
function decorate(task, { full = false } = {}) {
  const db = getDb()
  const subtasks = db.prepare('SELECT * FROM subtasks WHERE task_id = ? ORDER BY position, id').all(task.id)
  const lastNote = db.prepare("SELECT note FROM task_events WHERE task_id = ? AND note != '' ORDER BY id DESC LIMIT 1").get(task.id)
  const out = {
    ...task,
    company_label: companyLabel(task.company),
    topic_label: topicLabel(task.topic),
    topic_color: topicColor(task.topic),
    subtasks,
    progress: progressOf(task, subtasks),
    last_note: lastNote?.note ?? '',
    ...dueInfo(task),
    comment_count: db.prepare('SELECT COUNT(*) AS n FROM comments WHERE task_id = ?').get(task.id).n,
    file_count: db.prepare('SELECT COUNT(*) AS n FROM files WHERE task_id = ?').get(task.id).n,
  }
  if (full) {
    out.files = db.prepare('SELECT id, name, mime, size, uploaded_by, uploader_id, source, created_at FROM files WHERE task_id = ? ORDER BY id').all(task.id)
    out.comments = db.prepare('SELECT * FROM comments WHERE task_id = ? ORDER BY id').all(task.id)
    out.events = db.prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY id DESC LIMIT 50').all(task.id)
  }
  return out
}

export function listTasks({ status, owner, company, topic, includeDone = true, withComments = false } = {}) {
  const where = []
  const args = []
  if (status) { statusOk(status); where.push('status = ?'); args.push(status) }
  if (owner) { where.push('owner = ?'); args.push(owner) }
  if (company) { where.push('(company = ? OR company = ?)'); args.push(normalizeCompany(company), 'beide') }
  if (topic) { where.push('topic = ?'); args.push(topic) }
  if (!includeDone && !status) where.push("status != 'done'")
  const sql = `SELECT * FROM tasks ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'blocked' THEN 1 WHEN 'open' THEN 2 ELSE 3 END,
                        updated_at DESC`
  return getDb().prepare(sql).all(...args).map((t) => decorate(t, { full: withComments }))
}

export function getTask(id) {
  const task = getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id))
  need(task, `Task ${id} not found`)
  return decorate(task, { full: true })
}

function logEvent(taskId, status, note, source) {
  getDb().prepare('INSERT INTO task_events (task_id, status, note, source) VALUES (?, ?, ?, ?)')
    .run(taskId, status, note, source)
}

const stepTitle = (s) => str(typeof s === 'string' ? s : s?.title, 300)

function insertSubtasks(taskId, steps, source, { at } = {}) {
  need(Array.isArray(steps), 'subtasks must be a list')
  const db = getDb()
  const titles = steps.map(stepTitle)
  need(titles.every(Boolean), 'every subtask needs a title')
  let pos
  if (at === undefined) {
    pos = (db.prepare('SELECT MAX(position) AS m FROM subtasks WHERE task_id = ?').get(taskId).m ?? -1) + 1
  } else {
    // Insert before position `at` (0-based): shift the later steps down
    pos = Math.max(0, Number(at))
    db.prepare('UPDATE subtasks SET position = position + ? WHERE task_id = ? AND position >= ?').run(titles.length, taskId, pos)
  }
  const ins = db.prepare(`INSERT INTO subtasks (task_id, position, title, status, note, done_at)
                          VALUES (?, ?, ?, ?, ?, CASE WHEN ? = 'done' THEN ${NOW} END)`)
  steps.forEach((s, i) => {
    const status = (typeof s === 'object' && s?.status) || 'open'
    statusOk(status)
    ins.run(taskId, pos + i, titles[i], status, str(typeof s === 'object' ? s?.note : '', 2000), status)
  })
  renumber(taskId)
  if (source) logEvent(taskId, null, `${titles.length} step(s) added`, source)
}

function renumber(taskId) {
  const db = getDb()
  const rows = db.prepare('SELECT id FROM subtasks WHERE task_id = ? ORDER BY position, id').all(taskId)
  const upd = db.prepare('UPDATE subtasks SET position = ? WHERE id = ?')
  rows.forEach((r, i) => upd.run(i, r.id))
}

/**
 * Task status follows its steps: all steps done → done; work on a step
 * starts an open task; reopening a step of a done task puts it back in work.
 * "blocked" is only ever set by hand.
 */
function syncStatus(taskId, source) {
  const task = getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(taskId)
  const steps = getDb().prepare('SELECT status FROM subtasks WHERE task_id = ?').all(taskId)
  if (!steps.length) return
  const allDone = steps.every((s) => s.status === 'done')
  const started = steps.some((s) => s.status !== 'open')
  let next = task.status
  if (allDone) next = 'done'
  else if (task.status === 'done') next = 'in_progress'
  else if (task.status === 'open' && started) next = 'in_progress'
  if (next === task.status) return
  getDb().prepare(`UPDATE tasks SET status = ?, updated_at = ${NOW}, done_at = ${next === 'done' ? NOW : 'NULL'} WHERE id = ?`)
    .run(next, taskId)
  logEvent(taskId, next, next === 'done' ? 'All steps done' : '', source)
}

function checkCompanyTopic(input) {
  if (input.company) input.company = normalizeCompany(input.company)
  if (input.company) need(COMPANIES[input.company], `company must be one of ${Object.keys(COMPANIES).join(', ')}`)
  if (input.topic) need(str(input.topic, 50), 'topic must not be empty')
}

export function createTask(input, source = 'web') {
  const title = str(input.title, 300)
  need(title, 'title is required')
  const status = input.status || 'open'
  statusOk(status)
  if (input.due_date) need(isDateStr(input.due_date), 'due_date must be YYYY-MM-DD')
  input = { ...input }
  checkCompanyTopic(input)
  const db = getDb()
  const { lastInsertRowid: id } = db.prepare(
    `INSERT INTO tasks (title, description, status, owner, due_date, company, topic, result, link, done_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'done' THEN ${NOW} END)`,
  ).run(title, str(input.description), status, str(input.owner, 100), input.due_date || null,
    input.company || '', str(input.topic, 50), str(input.result, 5000), linkOk(input.link), status)
  logEvent(id, status, str(input.note), source)
  if (input.subtasks?.length) {
    insertSubtasks(id, input.subtasks, null)
    syncStatus(id, source)
  }
  return getTask(id)
}

export function updateTask(id, input, source = 'web') {
  const task = getTask(id)
  const fields = {}
  if (input.title !== undefined) { fields.title = str(input.title, 300); need(fields.title, 'title must not be empty') }
  if (input.description !== undefined) fields.description = str(input.description)
  if (input.owner !== undefined) fields.owner = str(input.owner, 100)
  if (input.company !== undefined) { const c = { company: input.company }; checkCompanyTopic(c); fields.company = c.company || '' }
  if (input.topic !== undefined) fields.topic = str(input.topic, 50)
  if (input.result !== undefined) fields.result = str(input.result, 5000)
  if (input.link !== undefined) fields.link = linkOk(input.link)
  if (input.due_date !== undefined) {
    need(input.due_date === null || input.due_date === '' || isDateStr(input.due_date), 'due_date must be YYYY-MM-DD')
    fields.due_date = input.due_date || null
  }
  const statusChanged = input.status !== undefined && input.status !== task.status
  if (input.status !== undefined) { statusOk(input.status); fields.status = input.status }
  const sets = Object.keys(fields).map((k) => `${k} = ?`)
  sets.push(`updated_at = ${NOW}`)
  if (statusChanged) sets.push(input.status === 'done' ? `done_at = ${NOW}` : 'done_at = NULL')
  getDb().prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...Object.values(fields), task.id)
  const note = str(input.note)
  if (statusChanged || note) logEvent(task.id, statusChanged ? input.status : null, note, source)
  return getTask(task.id)
}

export function deleteTask(id) {
  getTask(id)
  getDb().prepare('DELETE FROM tasks WHERE id = ?').run(Number(id))
  return { deleted: Number(id) }
}

/** Add steps to a task; `position` (0-based) inserts them before that step */
export function addSubtasks(taskId, steps, { position, source = 'web' } = {}) {
  getTask(taskId)
  insertSubtasks(Number(taskId), steps, source, { at: position })
  syncStatus(Number(taskId), source)
  touchTask(taskId)
  return getTask(taskId)
}

function getSubtask(id) {
  const st = getDb().prepare('SELECT * FROM subtasks WHERE id = ?').get(Number(id))
  need(st, `Subtask ${id} not found`)
  return st
}

const touchTask = (taskId) => getDb().prepare(`UPDATE tasks SET updated_at = ${NOW} WHERE id = ?`).run(Number(taskId))

/** Change a step: title, status, note, or move it (move: 'up' | 'down' | position) */
export function updateSubtask(id, input, source = 'web') {
  const st = getSubtask(id)
  const db = getDb()
  const fields = {}
  if (input.title !== undefined) { fields.title = str(input.title, 300); need(fields.title, 'title must not be empty') }
  if (input.note !== undefined) fields.note = str(input.note, 2000)
  const statusChanged = input.status !== undefined && input.status !== st.status
  if (input.status !== undefined) { statusOk(input.status); fields.status = input.status }
  const sets = Object.keys(fields).map((k) => `${k} = ?`)
  sets.push(`updated_at = ${NOW}`)
  if (statusChanged) sets.push(input.status === 'done' ? `done_at = ${NOW}` : 'done_at = NULL')
  db.prepare(`UPDATE subtasks SET ${sets.join(', ')} WHERE id = ?`).run(...Object.values(fields), st.id)

  if (input.move !== undefined || input.position !== undefined) {
    const order = db.prepare('SELECT id FROM subtasks WHERE task_id = ? ORDER BY position, id').all(st.task_id).map((r) => r.id)
    const from = order.indexOf(st.id)
    let to = input.move === 'up' ? from - 1 : input.move === 'down' ? from + 1 : Number(input.position)
    need(Number.isInteger(to), 'position must be a number')
    to = Math.max(0, Math.min(order.length - 1, to))
    order.splice(from, 1)
    order.splice(to, 0, st.id)
    const upd = db.prepare('UPDATE subtasks SET position = ? WHERE id = ?')
    order.forEach((sid, i) => upd.run(i, sid))
  }
  if (statusChanged) {
    const label = { done: 'done', in_progress: 'started', blocked: 'blocked', open: 'reopened' }[input.status]
    logEvent(st.task_id, null, `Step "${fields.title ?? st.title}" ${label}${fields.note ? ': ' + fields.note : ''}`, source)
    syncStatus(st.task_id, source)
  }
  touchTask(st.task_id)
  return getTask(st.task_id)
}

export function deleteSubtask(id, source = 'web') {
  const st = getSubtask(id)
  getDb().prepare('DELETE FROM subtasks WHERE id = ?').run(st.id)
  renumber(st.task_id)
  syncStatus(st.task_id, source)
  touchTask(st.task_id)
  return getTask(st.task_id)
}

export function addComment(taskId, input, source = 'web') {
  const task = getTask(taskId)
  const body = str(input.body, 5000)
  need(body, 'body is required')
  let subtaskId = null
  if (input.subtask_id) {
    const st = getSubtask(input.subtask_id)
    need(st.task_id === task.id, 'subtask belongs to another task')
    subtaskId = st.id
  }
  const author = str(input.author, 100) || (source === 'claude' ? 'Claude' : '')
  const { lastInsertRowid } = getDb().prepare(
    'INSERT INTO comments (task_id, subtask_id, author, author_id, body, source) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(task.id, subtaskId, author, str(input.author_id, 100), body, source)
  touchTask(task.id)
  return getDb().prepare('SELECT * FROM comments WHERE id = ?').get(lastInsertRowid)
}

export function updateComment(id, input) {
  const c = getDb().prepare('SELECT * FROM comments WHERE id = ?').get(Number(id))
  need(c, `Comment ${id} not found`)
  const body = str(input.body, 5000)
  need(body, 'body is required')
  getDb().prepare('UPDATE comments SET body = ? WHERE id = ?').run(body, c.id)
  touchTask(c.task_id)
  return getDb().prepare('SELECT * FROM comments WHERE id = ?').get(c.id)
}

export function deleteComment(id) {
  const r = getDb().prepare('DELETE FROM comments WHERE id = ?').run(Number(id))
  need(r.changes, `Comment ${id} not found`)
  return { deleted: Number(id) }
}

/** Companies, topics and templates for forms and for Claude */
export function catalog() {
  return {
    companies: Object.entries(COMPANIES).map(([id, c]) => ({ id, label: c.label })),
    topics: Object.entries(TOPICS).map(([id, t]) => ({ id, label: t.label, color: t.color })),
    templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, label: t.label, topic: t.topic, steps: t.steps })),
    statuses: TASK_STATUSES,
  }
}

// ─── Updates (reports and notes from Claude or people) ──────────────────────

const parseUpdate = (u) => u && { ...u, data: JSON.parse(u.data || '{}') }

/** Weekly figures belong to one company: wattstone or betonga */
function reportCompany(company, required = true) {
  const c = normalizeCompany(company)
  if (!c && !required) return ''
  need(REPORT_COMPANIES.includes(c), `company must be one of ${REPORT_COMPANIES.join(', ')}`)
  return c
}

export function addUpdate(input, source = 'web') {
  const company = reportCompany(input.company)
  const title = str(input.title, 300)
  need(title, 'title is required')
  const kind = str(input.kind, 50) || 'note'
  for (const k of ['period_start', 'period_end']) {
    if (input[k]) need(isDateStr(input[k]), `${k} must be YYYY-MM-DD`)
  }
  const data = input.data ?? {}
  need(typeof data === 'object' && !Array.isArray(data), 'data must be an object')
  for (const k of ['spend', 'clicks', 'impressions', 'conversions', 'conversion_value', 'revenue', 'orders']) {
    if (data[k] !== undefined) need(Number.isFinite(Number(data[k])), `data.${k} must be a number`)
  }
  const { lastInsertRowid } = getDb().prepare(
    `INSERT INTO updates (company, kind, channel, title, body, data, period_start, period_end, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(company, kind, str(input.channel, 50), title, str(input.body, 20000), JSON.stringify(data),
    input.period_start || null, input.period_end || null, source)
  return parseUpdate(getDb().prepare('SELECT * FROM updates WHERE id = ?').get(lastInsertRowid))
}

/** Updates that belong to the week: by period_start, else by the day they were posted */
export function listUpdates({ week, company, limit = 100 } = {}) {
  const c = reportCompany(company, false)
  const where = c ? 'WHERE company = ?' : ''
  const args = c ? [c] : []
  if (!week) {
    return getDb().prepare(`SELECT * FROM updates ${where} ORDER BY id DESC LIMIT ?`).all(...args, limit).map(parseUpdate)
  }
  need(isDateStr(week), 'week must be YYYY-MM-DD')
  const start = weekStart(week)
  const end = addDays(start, 6)
  return getDb().prepare(`SELECT * FROM updates ${where} ORDER BY id DESC LIMIT 2000`).all(...args)
    .map(parseUpdate)
    .filter((u) => {
      const day = u.period_start || localDate(new Date(u.created_at))
      return day >= start && day <= end
    })
    .slice(0, limit)
}

export function deleteUpdate(id) {
  const r = getDb().prepare('DELETE FROM updates WHERE id = ?').run(Number(id))
  need(r.changes, `Update ${id} not found`)
  return { deleted: Number(id) }
}

// ─── Manual costs ────────────────────────────────────────────────────────

export function addCost(input, source = 'web') {
  const company = reportCompany(input.company)
  need(isDateStr(input.date), 'date must be YYYY-MM-DD')
  const category = str(input.category, 100)
  need(category, 'category is required')
  const amount = Number(input.amount)
  need(Number.isFinite(amount), 'amount must be a number')
  const { lastInsertRowid } = getDb().prepare(
    'INSERT INTO costs (company, date, category, amount, note, source) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(company, input.date, category, amount, str(input.note, 500), source)
  return getDb().prepare('SELECT * FROM costs WHERE id = ?').get(lastInsertRowid)
}

export function listCosts({ week, company } = {}) {
  const c = reportCompany(company, false)
  const and = c ? ' AND company = ?' : ''
  const args = c ? [c] : []
  if (!week) return getDb().prepare(`SELECT * FROM costs WHERE 1=1${and} ORDER BY date DESC, id DESC LIMIT 200`).all(...args)
  need(isDateStr(week), 'week must be YYYY-MM-DD')
  const start = weekStart(week)
  return getDb().prepare(`SELECT * FROM costs WHERE date BETWEEN ? AND ?${and} ORDER BY date, id`)
    .all(start, addDays(start, 6), ...args)
}

export function deleteCost(id) {
  const r = getDb().prepare('DELETE FROM costs WHERE id = ?').run(Number(id))
  need(r.changes, `Cost ${id} not found`)
  return { deleted: Number(id) }
}

// ─── Reports: a week, a month or any range of days ─────────────────────────

const round2 = (n) => Math.round(n * 100) / 100
const ratio = (a, b) => (b > 0 ? a / b : null)
const delta = (now, before) => (now == null || before == null ? null : before > 0 ? (now - before) / before : null)
const inPeriod = (day, p) => day >= p.start && day <= p.end
const updateDay = (u) => u.period_start || localDate(new Date(u.created_at))
// One posting per week and channel counts; posting again for the same week replaces it
const weekKey = (u) => weekStart(updateDay(u))

/** Updates that belong to the period (by period_start, else by the day they were posted), newest first */
function updatesIn(p, company) {
  return getDb().prepare('SELECT * FROM updates WHERE company = ? ORDER BY id DESC LIMIT 5000').all(company)
    .map(parseUpdate).filter((u) => inPeriod(updateDay(u), p))
}
const costsIn = (p, company) => getDb().prepare('SELECT * FROM costs WHERE company = ? AND date BETWEEN ? AND ? ORDER BY date, id')
  .all(company, p.start, p.end)

function newestPer(updates, kind, key) {
  const seen = new Map()
  for (const u of updates) if (u.kind === kind && !seen.has(key(u))) seen.set(key(u), u) // newest first
  return [...seen.values()]
}

async function salesFor(p, updates, errors, rc) {
  if (shopifyConfigured(rc.shopify)) {
    try {
      return { ...(await fetchShopifySales(p.start, { days: p.days, c: rc.shopify })), source: 'shopify' }
    } catch (e) {
      errors.push(`Shopify: ${e.message}`)
    }
  }
  const posted = newestPer(updates, 'sales', weekKey)
  if (!posted.length) return null
  const sum = (k) => posted.reduce((n, u) => n + Number(u.data[k] ?? 0), 0)
  return {
    revenue: sum('revenue'), orders: sum('orders'),
    configuratorOrders: sum('configurator_orders'), configuratorRevenue: sum('configurator_revenue'),
    currency: config.currency, source: posted.some((u) => u.source === 'claude') ? 'claude' : 'manual',
  }
}

async function channelsFor(p, updates, errors, rc) {
  const posted = newestPer(updates.filter((u) => u.channel), 'ads_performance', (u) => `${u.channel}|${weekKey(u)}`)
  const channels = []
  const liveIds = new Set()
  const live = [
    ['google_ads', googleAdsConfigured, fetchGoogleAds, rc.googleAds],
    ['meta_ads', metaConfigured, fetchMetaAds, rc.meta],
  ]
  for (const [id, configured, fetcher, c] of live) {
    if (!configured(c)) continue
    try {
      channels.push({ id, name: channelLabel(id), source: 'api', ...(await fetcher(p.start, { days: p.days, c })) })
      liveIds.add(id) // live numbers win; Claude's text still shows under "Updates"
    } catch (e) {
      errors.push(`${channelLabel(id)}: ${e.message}`)
    }
  }
  const byChannel = new Map()
  for (const u of posted) {
    if (liveIds.has(u.channel)) continue
    const d = u.data
    const ch = byChannel.get(u.channel) ?? {
      id: u.channel, name: channelLabel(u.channel), source: 'manual',
      spend: 0, clicks: 0, impressions: 0, conversions: 0, conversionValue: 0, campaigns: new Map(),
    }
    if (u.source === 'claude') ch.source = 'claude'
    ch.spend += Number(d.spend ?? 0); ch.clicks += Number(d.clicks ?? 0); ch.impressions += Number(d.impressions ?? 0)
    ch.conversions += Number(d.conversions ?? 0); ch.conversionValue += Number(d.conversion_value ?? 0)
    for (const k of Array.isArray(d.top_campaigns) ? d.top_campaigns : []) {
      const name = String(k.name ?? '').slice(0, 200)
      const cur = ch.campaigns.get(name) ?? { name, spend: 0, clicks: 0, conversions: 0, conversionValue: 0 }
      cur.spend += Number(k.spend ?? 0); cur.clicks += Number(k.clicks ?? 0); cur.conversions += Number(k.conversions ?? 0)
      cur.conversionValue += Number(k.conversion_value ?? k.conversionValue ?? 0)
      ch.campaigns.set(name, cur)
    }
    byChannel.set(u.channel, ch)
  }
  for (const { campaigns, ...ch } of byChannel.values()) {
    channels.push({ ...ch, spend: round2(ch.spend), topCampaigns: [...campaigns.values()].sort((a, b) => b.spend - a.spend).slice(0, 15) })
  }
  return channels
}

async function figuresFor(p, company) {
  const rc = config.reports[company]
  const errors = []
  const updates = updatesIn(p, company)
  const [sales, channels] = await Promise.all([salesFor(p, updates, errors, rc), channelsFor(p, updates, errors, rc)])
  const costs = costsIn(p, company)
  const adSpend = channels.reduce((s, c) => s + c.spend, 0)
  const otherCosts = costs.reduce((s, c) => s + c.amount, 0)
  // Further figures Claude or people posted: data.metrics = { "Name": value }; newest wins
  const metrics = {}
  for (const u of [...updates].reverse()) Object.assign(metrics, u.data?.metrics ?? {})
  return { errors, updates, sales, channels, costs, adSpend, otherCosts, metrics }
}

const EMPTY_FIGURES = { errors: [], updates: [], sales: null, channels: [], costs: [], adSpend: 0, otherCosts: 0, metrics: {} }

/** What happened to the projects in the period, plus what needs attention / is coming up (as of today) */
function tasksFor(p, prev, company, taskIds) {
  const day = (iso) => (iso ? localDate(new Date(iso)) : null)
  let all = listTasks({ company, withComments: true })
  if (taskIds) all = all.filter((t) => taskIds.includes(t.id))
  const list = all.map((t) => {
    const stepsDone = t.subtasks.filter((st) => st.status === 'done' && st.done_at && inPeriod(day(st.done_at), p))
    const comments = (t.comments ?? []).filter((c) => inPeriod(day(c.created_at), p))
    const { comments: _all, ...rest } = t
    return {
      ...rest,
      steps_done_in_period: stepsDone.map((st) => st.title),
      steps_done_this_week: stepsDone.map((st) => st.title), // older name, same thing
      comments_in_period: comments.slice(-3).reverse().map((c) => ({
        author: c.author, body: c.body.slice(0, 300), created_at: c.created_at,
        step: c.subtask_id ? t.subtasks.find((st) => st.id === c.subtask_id)?.title ?? '' : '',
      })),
      comment_count_in_period: comments.length,
      created_in_period: inPeriod(day(t.created_at), p),
    }
  })
  const stepsDoneIn = (period) => all.reduce((n, t) => n + t.subtasks.filter((st) => st.status === 'done' && st.done_at && inPeriod(day(st.done_at), period)).length, 0)
  const doneIn = (period) => all.filter((t) => t.status === 'done' && t.done_at && inPeriod(day(t.done_at), period)).length
  return {
    done: list.filter((t) => t.status === 'done' && t.done_at && inPeriod(day(t.done_at), p)),
    in_progress: list.filter((t) => t.status === 'in_progress'),
    blocked: list.filter((t) => t.status === 'blocked'),
    open: list.filter((t) => t.status === 'open' && day(t.created_at) <= p.end),
    steps_done: stepsDoneIn(p),
    comments: list.reduce((n, t) => n + t.comment_count_in_period, 0),
    created: list.filter((t) => t.created_in_period).length,
    previous: { steps_done: stepsDoneIn(prev), projects_done: doneIn(prev) },
    // For the boss: what needs a decision or help, and what is due soon (as of today)
    attention: list.filter((t) => t.status === 'blocked' || t.overdue),
    upcoming: list.filter((t) => t.status !== 'done' && !t.overdue && t.due_in_days !== null && t.due_in_days <= 14)
      .sort((a, b) => a.due_in_days - b.due_in_days),
  }
}

const NEEDS_FIGURES = ['kpis', 'sales', 'spend', 'metrics', 'updates']

/**
 * One company's report as plain data.
 *   week      any date inside the week / month (default: last week / last month)
 *   opts      { period: 'week' | 'month' | 'custom', from, to,
 *               sections, highlights, intro, task_ids, tasks_only, use_plan }
 * Sections, highlights, intro and the projects shown come from (in this order): opts,
 * the plan saved for this week/month (by you or Claude), the company's settings.
 * Projects for "beide" show in both reports; figures only in their company's.
 */
export async function buildReport(week, company, opts = {}) {
  company = reportCompany(company)
  const kind = opts.period || 'week'
  need(['week', 'month', 'custom'].includes(kind), 'period must be week, month or custom')
  let period
  if (kind === 'custom') {
    need(isDateStr(opts.from) && isDateStr(opts.to), 'from and to must be YYYY-MM-DD')
    need(opts.from <= opts.to, 'from must be before to')
    period = makePeriod('custom', { from: opts.from, to: opts.to })
    need(period.days <= 400, 'choose at most about a year')
  } else {
    need(!week || isDateStr(week), 'date must be YYYY-MM-DD')
    const today = localDate()
    const date = week || (kind === 'month' ? addDays(`${today.slice(0, 7)}-01`, -1) : addDays(today, -7))
    period = makePeriod(kind, { date })
  }
  const prev = previousPeriod(period)
  const settings = getSettings(company)
  const plan = kind !== 'custom' && opts.use_plan !== false ? getPlan(company, kind, period.start) : null
  const sections = opts.sections ? sectionsOk(opts.sections)
    : plan?.sections ?? (opts.tasks_only ? TASK_SECTIONS : settings.sections)
  const taskIds = opts.task_ids ?? plan?.task_ids ?? null
  const withFigures = sections.some((s) => NEEDS_FIGURES.includes(s))
  const [cur, before] = withFigures
    ? await Promise.all([figuresFor(period, company), figuresFor(prev, company)])
    : [EMPTY_FIGURES, EMPTY_FIGURES]

  const totalSpend = cur.adSpend + cur.otherCosts
  const prevSpend = before.adSpend + before.otherCosts
  const revenue = cur.sales?.revenue ?? null
  const roas = cur.sales ? ratio(cur.sales.revenue, cur.adSpend) : null
  const prevRoas = before.sales ? ratio(before.sales.revenue, before.adSpend) : null
  const sumCh = (f, k) => f.channels.reduce((s, c) => s + (c[k] || 0), 0)
  const tasks = tasksFor(period, prev, company, taskIds)
  const prevChannel = new Map(before.channels.map((c) => [c.id, c]))

  return {
    generated_at: new Date().toISOString(),
    company,
    company_name: config.reports[company].name,
    site: COMPANIES[company].site,
    recipients: settings.recipients,
    cc: settings.cc,
    currency: cur.sales?.currency || config.currency,
    period,
    week: period, // older name: the dashboard and e-mail read .week.label / .range / .start
    sections,
    highlights: opts.highlights ?? plan?.highlights ?? [],
    intro: opts.intro ?? plan?.intro ?? '',
    plan: plan ? { source: plan.source, updated_at: plan.updated_at, task_ids: plan.task_ids } : null,
    sales: cur.sales && {
      ...cur.sales,
      revenue: round2(cur.sales.revenue),
      configuratorRevenue: round2(cur.sales.configuratorRevenue),
      aov: ratio(cur.sales.revenue, cur.sales.orders),
    },
    spend: {
      ads: round2(cur.adSpend),
      other: round2(cur.otherCosts),
      total: round2(totalSpend),
      channels: cur.channels.map((c) => ({ ...c, change: delta(c.spend, prevChannel.get(c.id)?.spend ?? null) })),
      costs: cur.costs,
    },
    kpis: {
      roas,
      cost_per_order: cur.sales && cur.adSpend > 0 ? ratio(cur.adSpend, cur.sales.orders) : null,
      clicks: sumCh(cur, 'clicks'),
      ad_conversions: sumCh(cur, 'conversions'),
    },
    previous: {
      period: prev,
      week: prev,
      revenue: before.sales?.revenue ?? null,
      orders: before.sales?.orders ?? null,
      spend: round2(prevSpend),
      roas: prevRoas,
      clicks: sumCh(before, 'clicks'),
      ad_conversions: sumCh(before, 'conversions'),
      steps_done: tasks.previous.steps_done,
      projects_done: tasks.previous.projects_done,
    },
    change: {
      revenue: before.sales && cur.sales ? delta(revenue, before.sales.revenue) : null,
      orders: before.sales && cur.sales ? delta(cur.sales.orders, before.sales.orders) : null,
      spend: delta(totalSpend, prevSpend),
      roas: delta(roas, prevRoas),
      clicks: delta(sumCh(cur, 'clicks'), sumCh(before, 'clicks')),
      ad_conversions: delta(sumCh(cur, 'conversions'), sumCh(before, 'conversions')),
      steps_done: delta(tasks.steps_done, tasks.previous.steps_done),
      projects_done: delta(tasks.done.length, tasks.previous.projects_done),
    },
    metrics: cur.metrics,
    tasks,
    // Figures-only posts (ads, sales) already show in the tables above
    updates: cur.updates.filter((u) => u.body || !['ads_performance', 'sales'].includes(u.kind)),
    sources: {
      shopify: shopifyConfigured(config.reports[company].shopify) ? 'api' : (cur.sales?.source ?? 'not connected'),
      google_ads: googleAdsConfigured(config.reports[company].googleAds) ? 'api' : (cur.channels.find((c) => c.id === 'google_ads')?.source ?? 'not connected'),
      meta_ads: metaConfigured(config.reports[company].meta) ? 'api' : (cur.channels.find((c) => c.id === 'meta_ads')?.source ?? 'not connected'),
    },
    errors: cur.errors,
  }
}

export function sentReports(limit = 20) {
  return getDb().prepare('SELECT id, company, week_start, period_kind, period_end, kind, recipients, sent_at FROM reports ORDER BY id DESC LIMIT ?').all(limit)
}
