import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

process.env.REPORT_SKIP_DOTENV = '1'
process.env.DB_PATH = ':memory:'
process.env.REPORT_API_KEY = 'test-key'
process.env.DASHBOARD_PASSWORD = 'pw'
process.env.PUBLIC_URL = 'http://localhost'
for (const k of ['SHOPIFY_STORE_DOMAIN', 'GOOGLE_ADS_DEVELOPER_TOKEN', 'META_ACCESS_TOKEN', 'SMTP_HOST']) delete process.env[k]

const dates = await import('../src/dates.js')
const svc = await import('../src/service.js')
const { renderHtml, renderText } = await import('../src/email.js')
const { tick, isDue } = await import('../src/scheduler.js')
const { createServer } = await import('../src/server.js')
const { getDb } = await import('../src/db.js')

test('week helpers', () => {
  assert.equal(dates.weekStart('2026-12-06'), '2026-11-30') // Sunday → Monday before
  assert.equal(dates.weekStart('2026-11-30'), '2026-11-30')
  assert.equal(dates.describeWeek('2026-11-30').label, 'KW 49 / 2026')
  assert.equal(dates.describeWeek('2026-12-28').label, 'KW 53 / 2026')
  assert.equal(dates.zoneOffset('2026-12-01'), '+01:00')
  assert.equal(dates.zoneOffset('2026-07-01'), '+02:00')
  // Monday 7 Dec 2026 09:00 Berlin → last complete week starts 30 Nov
  assert.equal(dates.previousWeekStart(new Date('2026-12-07T08:00:00Z')), '2026-11-30')
})

test('task lifecycle with history', () => {
  const t = svc.createTask({ title: 'Google Ads Kampagne Winter', owner: 'Katharina' }, 'claude')
  assert.equal(t.status, 'open')
  const u = svc.updateTask(t.id, { status: 'in_progress', note: 'Anzeigengruppen angelegt' }, 'claude')
  assert.equal(u.status, 'in_progress')
  assert.equal(u.events[0].note, 'Anzeigengruppen angelegt')
  assert.equal(u.events[0].source, 'claude')
  const d = svc.updateTask(t.id, { status: 'done' })
  assert.ok(d.done_at)
  assert.throws(() => svc.updateTask(t.id, { status: 'whatever' }), /status must be/)
  assert.throws(() => svc.createTask({ title: '' }), /title is required/)
})

test('report uses Claude-posted ads and sales, latest post per channel wins', async () => {
  const week = '2026-11-30'
  svc.addUpdate({ kind: 'ads_performance', channel: 'google_ads', title: 'old', period_start: week, data: { spend: 999 } }, 'claude')
  svc.addUpdate({ kind: 'ads_performance', channel: 'google_ads', title: 'Ads KW 49', body: 'CPC gesunken', period_start: week,
    data: { spend: 400, clicks: 800, conversions: 12, metrics: { CTR: '4,1 %' } } }, 'claude')
  svc.addUpdate({ kind: 'ads_performance', channel: 'meta_ads', title: 'Meta', period_start: week, data: { spend: 100 } }, 'claude')
  svc.addUpdate({ kind: 'sales', title: 'Verkäufe', period_start: week, data: { revenue: 5000, orders: 10, configurator_orders: 4 } })
  svc.addUpdate({ kind: 'sales', title: 'Verkäufe Vorwoche', period_start: '2026-11-23', data: { revenue: 4000, orders: 8 } })
  svc.addCost({ date: '2026-12-02', category: 'Agentur', amount: 250 })
  svc.addCost({ date: '2026-12-08', category: 'Nächste Woche', amount: 1 })

  const r = await svc.buildReport('2026-12-03')
  assert.equal(r.week.start, week)
  assert.equal(r.spend.ads, 500)
  assert.equal(r.spend.other, 250)
  assert.equal(r.spend.total, 750)
  assert.equal(r.sales.revenue, 5000)
  assert.equal(r.sales.aov, 500)
  assert.equal(r.kpis.roas, 10)
  assert.equal(r.kpis.cost_per_order, 50)
  assert.equal(r.change.revenue, 0.25)
  assert.equal(r.metrics.CTR, '4,1 %')
  assert.equal(r.sources.google_ads, 'claude')
  assert.equal(r.sources.shopify, 'manual')
  assert.ok(r.updates.some((u) => u.body === 'CPC gesunken'))

  const html = renderHtml(r)
  assert.match(html, /KW 49 \/ 2026/)
  assert.match(html, /5\.000,00/)
  assert.match(html, /Google Ads/)
  assert.doesNotMatch(html, /<script/i)
  assert.match(renderText(r), /ROAS:\s+10x/)
})

test('report escapes HTML from posted text', async () => {
  svc.addUpdate({ title: '<img src=x onerror=alert(1)>', period_start: '2026-11-30' })
  const html = renderHtml(await svc.buildReport('2026-11-30'))
  assert.doesNotMatch(html, /<img src=x/)
})

test('scheduler sends once per week, only when due', async () => {
  const mon9 = new Date('2026-12-07T08:00:00Z') // Monday 09:00 Berlin
  const sun = new Date('2026-12-13T20:00:00Z') // Sunday after: last complete week is still 30 Nov
  assert.equal(isDue(new Date('2026-12-07T06:00:00Z')), false) // Monday 07:00
  assert.equal(isDue(mon9), true)
  const sent = []
  const fake = async ({ week, kind }) => {
    sent.push(week)
    getDb().prepare('INSERT INTO reports (week_start, kind, recipients, data) VALUES (?, ?, ?, ?)').run(week, kind, 'boss@x', '{}')
    return { week }
  }
  await tick(mon9, fake)
  await tick(new Date('2026-12-07T08:05:00Z'), fake)
  await tick(new Date('2026-12-09T08:05:00Z'), fake)
  assert.deepEqual(sent, ['2026-11-30'])
  await tick(sun, fake)
  assert.deepEqual(sent, ['2026-11-30'])
})

let server, base
before(async () => {
  server = createServer()
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

test('HTTP auth', async () => {
  assert.equal((await fetch(`${base}/api/tasks`)).status, 401)
  assert.equal((await fetch(`${base}/api/tasks`, { headers: { Authorization: 'Bearer nope' } })).status, 401)
  assert.equal((await fetch(`${base}/api/tasks`, { headers: { Authorization: 'Bearer test-key' } })).status, 200)
  const basic = 'Basic ' + Buffer.from('admin:pw').toString('base64')
  const page = await fetch(`${base}/`, { headers: { Authorization: basic } })
  assert.equal(page.status, 200)
  assert.match(await page.text(), /Wochenbericht/)
  assert.equal((await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: basic } })).status, 401)
})

test('HTTP API validation and CRUD', async () => {
  const h = { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' }
  const bad = await fetch(`${base}/api/tasks`, { method: 'POST', headers: h, body: JSON.stringify({}) })
  assert.equal(bad.status, 400)
  const created = await (await fetch(`${base}/api/tasks`, { method: 'POST', headers: h, body: JSON.stringify({ title: 'API task' }) })).json()
  const patched = await fetch(`${base}/api/tasks/${created.id}`, { method: 'PATCH', headers: h, body: JSON.stringify({ status: 'blocked', note: 'wartet auf Fotos' }) })
  assert.equal((await patched.json()).status, 'blocked')
  assert.equal((await fetch(`${base}/api/tasks/99999`, { headers: h })).status, 404)
  const report = await (await fetch(`${base}/api/report?week=2026-11-30`, { headers: h })).json()
  assert.equal(report.week.label, 'KW 49 / 2026')
})

async function mcp(path, body, auth = { Authorization: 'Bearer test-key' }) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: await res.json().catch(() => null) }
}

test('MCP connector: list tools and update a task as Claude', async () => {
  const init = await mcp('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
  assert.equal(init.status, 200)
  assert.equal(init.json.result.serverInfo.name, 'betonzaun-report')

  const tools = await mcp('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' })
  const names = tools.json.result.tools.map((t) => t.name)
  for (const n of ['list_tasks', 'create_task', 'update_task', 'post_ads_performance', 'post_update', 'add_cost', 'get_weekly_report', 'send_weekly_report']) {
    assert.ok(names.includes(n), n)
  }

  const created = await mcp('/mcp/test-key', { jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'create_task', arguments: { title: 'SEO Texte Holzzaun', status: 'in_progress' } } }, {})
  const task = JSON.parse(created.json.result.content[0].text)
  assert.equal(task.events[0].source, 'claude')

  const ads = await mcp('/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'post_ads_performance', arguments: { channel: 'microsoft_ads', period_start: '2026-11-30', spend: 50, summary: 'Test' } } })
  assert.equal(ads.json.result.isError, undefined)
  const r = await svc.buildReport('2026-11-30')
  assert.equal(r.spend.ads, 550)

  const bad = await mcp('/mcp', { jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'update_task', arguments: { id: 424242, status: 'done' } } })
  assert.equal(bad.json.result.isError, true)

  assert.equal((await mcp('/mcp/wrong-key', { jsonrpc: '2.0', id: 6, method: 'tools/list' }, {})).status, 401)
})
