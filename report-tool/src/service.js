/**
 * Everything the dashboard, the API, the e-mail and Claude (MCP) can do.
 * The HTTP API and the MCP tools are thin wrappers around these functions.
 */
import { getDb, TASK_STATUSES } from './db.js'
import { config } from './config.js'
import { addDays, describeWeek, isDateStr, localDate, weekStart } from './dates.js'
import { shopifyConfigured, fetchShopifySales } from './sources/shopify.js'
import { googleAdsConfigured, fetchGoogleAds } from './sources/googleAds.js'
import { metaConfigured, fetchMetaAds } from './sources/meta.js'
import { channelLabel } from './channels.js'

export { CHANNELS } from './channels.js'

export class InputError extends Error {}

const need = (cond, msg) => { if (!cond) throw new InputError(msg) }
const str = (v, max = 5000) => (v == null ? '' : String(v).slice(0, max).trim())


// ─── Tasks ────────────────────────────────────────────────────────────────

const parseTask = (t) => t && { ...t }

export function listTasks({ status, owner, includeDone = true } = {}) {
  const where = []
  const args = []
  if (status) { need(TASK_STATUSES.includes(status), `status must be one of ${TASK_STATUSES.join(', ')}`); where.push('status = ?'); args.push(status) }
  if (owner) { where.push('owner = ?'); args.push(owner) }
  if (!includeDone && !status) where.push("status != 'done'")
  const sql = `SELECT * FROM tasks ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'blocked' THEN 1 WHEN 'open' THEN 2 ELSE 3 END,
                        updated_at DESC`
  return getDb().prepare(sql).all(...args).map(parseTask)
}

export function getTask(id) {
  const task = getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id))
  need(task, `Task ${id} not found`)
  task.events = getDb().prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY id DESC LIMIT 50').all(task.id)
  return task
}

export function createTask(input, source = 'web') {
  const title = str(input.title, 300)
  need(title, 'title is required')
  const status = input.status || 'open'
  need(TASK_STATUSES.includes(status), `status must be one of ${TASK_STATUSES.join(', ')}`)
  if (input.due_date) need(isDateStr(input.due_date), 'due_date must be YYYY-MM-DD')
  const db = getDb()
  const { lastInsertRowid } = db.prepare(
    `INSERT INTO tasks (title, description, status, owner, due_date, done_at)
     VALUES (?, ?, ?, ?, ?, CASE WHEN ? = 'done' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END)`,
  ).run(title, str(input.description), status, str(input.owner, 100), input.due_date || null, status)
  db.prepare('INSERT INTO task_events (task_id, status, note, source) VALUES (?, ?, ?, ?)')
    .run(lastInsertRowid, status, str(input.note), source)
  return getTask(lastInsertRowid)
}

export function updateTask(id, input, source = 'web') {
  const task = getTask(id)
  const fields = {}
  if (input.title !== undefined) { fields.title = str(input.title, 300); need(fields.title, 'title must not be empty') }
  if (input.description !== undefined) fields.description = str(input.description)
  if (input.owner !== undefined) fields.owner = str(input.owner, 100)
  if (input.due_date !== undefined) {
    need(input.due_date === null || input.due_date === '' || isDateStr(input.due_date), 'due_date must be YYYY-MM-DD')
    fields.due_date = input.due_date || null
  }
  const statusChanged = input.status !== undefined && input.status !== task.status
  if (input.status !== undefined) {
    need(TASK_STATUSES.includes(input.status), `status must be one of ${TASK_STATUSES.join(', ')}`)
    fields.status = input.status
  }
  const db = getDb()
  const sets = Object.keys(fields).map((k) => `${k} = ?`)
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')")
  if (statusChanged) sets.push(input.status === 'done' ? "done_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')" : 'done_at = NULL')
  db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...Object.values(fields), task.id)
  const note = str(input.note)
  if (statusChanged || note) {
    db.prepare('INSERT INTO task_events (task_id, status, note, source) VALUES (?, ?, ?, ?)')
      .run(task.id, statusChanged ? input.status : null, note, source)
  }
  return getTask(task.id)
}

export function deleteTask(id) {
  getTask(id)
  getDb().prepare('DELETE FROM tasks WHERE id = ?').run(Number(id))
  return { deleted: Number(id) }
}

// ─── Updates (reports and notes from Claude or people) ──────────────────────

const parseUpdate = (u) => u && { ...u, data: JSON.parse(u.data || '{}') }

export function addUpdate(input, source = 'web') {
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
    `INSERT INTO updates (kind, channel, title, body, data, period_start, period_end, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(kind, str(input.channel, 50), title, str(input.body, 20000), JSON.stringify(data),
    input.period_start || null, input.period_end || null, source)
  return parseUpdate(getDb().prepare('SELECT * FROM updates WHERE id = ?').get(lastInsertRowid))
}

/** Updates that belong to the week: by period_start, else by the day they were posted */
export function listUpdates({ week, limit = 100 } = {}) {
  if (!week) {
    return getDb().prepare('SELECT * FROM updates ORDER BY id DESC LIMIT ?').all(limit).map(parseUpdate)
  }
  need(isDateStr(week), 'week must be YYYY-MM-DD')
  const start = weekStart(week)
  const end = addDays(start, 6)
  return getDb().prepare('SELECT * FROM updates ORDER BY id DESC LIMIT 2000').all()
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
  need(isDateStr(input.date), 'date must be YYYY-MM-DD')
  const category = str(input.category, 100)
  need(category, 'category is required')
  const amount = Number(input.amount)
  need(Number.isFinite(amount), 'amount must be a number')
  const { lastInsertRowid } = getDb().prepare(
    'INSERT INTO costs (date, category, amount, note, source) VALUES (?, ?, ?, ?, ?)',
  ).run(input.date, category, amount, str(input.note, 500), source)
  return getDb().prepare('SELECT * FROM costs WHERE id = ?').get(lastInsertRowid)
}

export function listCosts({ week } = {}) {
  if (!week) return getDb().prepare('SELECT * FROM costs ORDER BY date DESC, id DESC LIMIT 200').all()
  need(isDateStr(week), 'week must be YYYY-MM-DD')
  const start = weekStart(week)
  return getDb().prepare('SELECT * FROM costs WHERE date BETWEEN ? AND ? ORDER BY date, id')
    .all(start, addDays(start, 6))
}

export function deleteCost(id) {
  const r = getDb().prepare('DELETE FROM costs WHERE id = ?').run(Number(id))
  need(r.changes, `Cost ${id} not found`)
  return { deleted: Number(id) }
}

// ─── Weekly report ─────────────────────────────────────────────────────────

const round2 = (n) => Math.round(n * 100) / 100
const ratio = (a, b) => (b > 0 ? a / b : null)
const delta = (now, before) => (before > 0 ? (now - before) / before : null)

/** Latest posted update per channel in the week (re-posting replaces, never doubles) */
function latestPerChannel(updates, kind) {
  const byChannel = new Map()
  for (const u of updates) { // newest first
    if (u.kind === kind && u.channel && !byChannel.has(u.channel)) byChannel.set(u.channel, u)
  }
  return byChannel
}

async function salesForWeek(start, updates, errors) {
  if (shopifyConfigured()) {
    try {
      return { ...(await fetchShopifySales(start)), source: 'shopify' }
    } catch (e) {
      errors.push(`Shopify: ${e.message}`)
    }
  }
  const posted = updates.find((u) => u.kind === 'sales')
  if (posted) {
    const d = posted.data
    return {
      revenue: Number(d.revenue ?? 0), orders: Number(d.orders ?? 0),
      configuratorOrders: Number(d.configurator_orders ?? 0), configuratorRevenue: Number(d.configurator_revenue ?? 0),
      currency: config.currency, source: posted.source === 'claude' ? 'claude' : 'manual',
    }
  }
  return null
}

async function channelsForWeek(start, updates, errors) {
  const posted = latestPerChannel(updates, 'ads_performance')
  const channels = []
  const live = [
    ['google_ads', googleAdsConfigured, fetchGoogleAds],
    ['meta_ads', metaConfigured, fetchMetaAds],
  ]
  for (const [id, configured, fetcher] of live) {
    if (!configured()) continue
    try {
      channels.push({ id, name: channelLabel(id), source: 'api', ...(await fetcher(start)) })
      posted.delete(id) // live numbers win; Claude's text still shows under "Updates"
    } catch (e) {
      errors.push(`${channelLabel(id)}: ${e.message}`)
    }
  }
  for (const [id, u] of posted) {
    const d = u.data
    channels.push({
      id, name: channelLabel(id), source: u.source === 'claude' ? 'claude' : 'manual',
      spend: Number(d.spend ?? 0), clicks: Number(d.clicks ?? 0), impressions: Number(d.impressions ?? 0),
      conversions: Number(d.conversions ?? 0), conversionValue: Number(d.conversion_value ?? 0),
      topCampaigns: Array.isArray(d.top_campaigns) ? d.top_campaigns.slice(0, 5) : [],
    })
  }
  return channels
}

function tasksForWeek(start, end) {
  const inWeek = (iso) => iso && localDate(new Date(iso)) >= start && localDate(new Date(iso)) <= end
  const all = listTasks()
  const lastNote = getDb().prepare(
    "SELECT note FROM task_events WHERE task_id = ? AND note != '' ORDER BY id DESC LIMIT 1",
  )
  const withNote = (t) => ({ ...t, last_note: lastNote.get(t.id)?.note ?? '' })
  return {
    done: all.filter((t) => t.status === 'done' && inWeek(t.done_at)).map(withNote),
    in_progress: all.filter((t) => t.status === 'in_progress').map(withNote),
    blocked: all.filter((t) => t.status === 'blocked').map(withNote),
    open: all.filter((t) => t.status === 'open').map(withNote),
  }
}

async function weekFigures(start) {
  const end = addDays(start, 6)
  const errors = []
  const updates = listUpdates({ week: start, limit: 1000 })
  const [sales, channels] = await Promise.all([
    salesForWeek(start, updates, errors),
    channelsForWeek(start, updates, errors),
  ])
  const costs = listCosts({ week: start })
  const adSpend = channels.reduce((s, c) => s + c.spend, 0)
  const otherCosts = costs.reduce((s, c) => s + c.amount, 0)

  // Further figures Claude or people posted: data.metrics = { "Name": value }; newest wins
  const metrics = {}
  for (const u of [...updates].reverse()) Object.assign(metrics, u.data?.metrics ?? {})

  return { start, end, errors, updates, sales, channels, costs, adSpend, otherCosts, metrics }
}

/** The whole weekly report as plain data (start = any date inside the week) */
export async function buildReport(week) {
  need(!week || isDateStr(week), 'week must be YYYY-MM-DD')
  const start = weekStart(week || addDays(localDate(), -7))
  const [cur, prev] = await Promise.all([weekFigures(start), weekFigures(addDays(start, -7))])

  const totalSpend = cur.adSpend + cur.otherCosts
  const revenue = cur.sales?.revenue ?? 0
  const orders = cur.sales?.orders ?? 0
  const prevSpend = prev.adSpend + prev.otherCosts

  return {
    generated_at: new Date().toISOString(),
    company: config.company,
    currency: cur.sales?.currency || config.currency,
    week: describeWeek(start),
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
      channels: cur.channels,
      costs: cur.costs,
    },
    kpis: {
      roas: cur.sales ? ratio(revenue, cur.adSpend) : null,
      cost_per_order: cur.sales ? ratio(cur.adSpend, orders) : null,
      clicks: cur.channels.reduce((s, c) => s + (c.clicks || 0), 0),
      ad_conversions: cur.channels.reduce((s, c) => s + (c.conversions || 0), 0),
    },
    previous: {
      week: describeWeek(prev.start),
      revenue: prev.sales?.revenue ?? null,
      orders: prev.sales?.orders ?? null,
      spend: round2(prevSpend),
    },
    change: {
      revenue: prev.sales && cur.sales ? delta(revenue, prev.sales.revenue) : null,
      orders: prev.sales && cur.sales ? delta(orders, prev.sales.orders) : null,
      spend: delta(totalSpend, prevSpend),
    },
    metrics: cur.metrics,
    tasks: tasksForWeek(cur.start, cur.end),
    // Figures-only posts (ads, sales) already show in the tables above
    updates: cur.updates.filter((u) => u.body || !['ads_performance', 'sales'].includes(u.kind)),
    sources: {
      shopify: shopifyConfigured() ? 'api' : (cur.sales?.source ?? 'nicht verbunden'),
      google_ads: googleAdsConfigured() ? 'api' : (cur.channels.find((c) => c.id === 'google_ads')?.source ?? 'nicht verbunden'),
      meta_ads: metaConfigured() ? 'api' : (cur.channels.find((c) => c.id === 'meta_ads')?.source ?? 'nicht verbunden'),
    },
    errors: cur.errors,
  }
}

export function sentReports(limit = 20) {
  return getDb().prepare('SELECT id, week_start, kind, recipients, sent_at FROM reports ORDER BY id DESC LIMIT ?').all(limit)
}
