import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

process.env.REPORT_SKIP_DOTENV = '1'
process.env.DB_PATH = ':memory:'
process.env.REPORT_API_KEY = 'test-key'
process.env.DASHBOARD_PASSWORD = 'pw'
process.env.PUBLIC_URL = 'http://localhost'
for (const k of Object.keys(process.env)) {
  if (/^(WATTSTONE_|BETONGA_)|^(SHOPIFY_|GOOGLE_ADS_|META_|SMTP_)/.test(k)) delete process.env[k]
}

const dates = await import('../src/dates.js')
const svc = await import('../src/service.js')
const { renderHtml, renderText } = await import('../src/email.js')
const { tick, isDue } = await import('../src/scheduler.js')
const { createServer } = await import('../src/server.js')
const { getDb } = await import('../src/db.js')

test('week helpers', () => {
  assert.equal(dates.weekStart('2026-12-06'), '2026-11-30') // Sunday → Monday before
  assert.equal(dates.weekStart('2026-11-30'), '2026-11-30')
  assert.equal(dates.describeWeek('2026-11-30').label, 'Week 49 / 2026')
  assert.equal(dates.describeWeek('2026-12-28').label, 'Week 53 / 2026')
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
  const ws = { company: 'wattstone' }
  svc.addUpdate({ ...ws, kind: 'ads_performance', channel: 'google_ads', title: 'old', period_start: week, data: { spend: 999 } }, 'claude')
  svc.addUpdate({ ...ws, kind: 'ads_performance', channel: 'google_ads', title: 'Ads KW 49', body: 'CPC gesunken', period_start: week,
    data: { spend: 400, clicks: 800, conversions: 12, metrics: { CTR: '4,1 %' } } }, 'claude')
  svc.addUpdate({ ...ws, kind: 'ads_performance', channel: 'meta_ads', title: 'Meta', period_start: week, data: { spend: 100 } }, 'claude')
  svc.addUpdate({ ...ws, kind: 'sales', title: 'Verkäufe', period_start: week, data: { revenue: 5000, orders: 10, configurator_orders: 4 } })
  svc.addUpdate({ ...ws, kind: 'sales', title: 'Verkäufe Vorwoche', period_start: '2026-11-23', data: { revenue: 4000, orders: 8 } })
  svc.addCost({ ...ws, date: '2026-12-02', category: 'Agentur', amount: 250 })
  svc.addCost({ ...ws, date: '2026-12-08', category: 'Nächste Woche', amount: 1 })
  // Betonga's figures stay in Betonga's report
  svc.addUpdate({ company: 'betonga', kind: 'ads_performance', channel: 'google_ads', title: 'BG', period_start: week, data: { spend: 77 } }, 'claude')
  svc.addCost({ company: 'betonga', date: '2026-12-02', category: 'Druck', amount: 30 })
  assert.throws(() => svc.addCost({ date: '2026-12-02', category: 'x', amount: 1 }), /company must be/)
  await assert.rejects(svc.buildReport('2026-12-03'), /company must be/)

  const r = await svc.buildReport('2026-12-03', 'wattstone')
  assert.equal(r.company_name, 'Wattstone GmbH')
  assert.deepEqual(r.recipients, ['bm@wattstone.de'])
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
  assert.match(html, /Week 49 \/ 2026/)
  assert.match(html, /5,000\.00/)
  assert.match(html, /Google Ads/)
  assert.doesNotMatch(html, /<script/i)
  assert.match(renderText(r), /ROAS:\s+10x/)
  assert.match(html, /#ffe24d/) // Wattstone yellow

  const b = await svc.buildReport('2026-12-03', 'betonzaun') // old id still works
  assert.equal(b.company, 'betonga')
  assert.equal(b.company_name, 'Betonga GmbH')
  assert.deepEqual(b.recipients, ['bm@betonga.de'])
  assert.equal(b.spend.ads, 77)
  assert.equal(b.spend.total, 107)
  assert.equal(b.sales, null)
  const bh = renderHtml(b)
  assert.match(bh, /#e91e8c/) // Betonga magenta
  assert.match(bh, /logo-betonga-light\.png/)
  assert.doesNotMatch(bh, /#ffe24d;font-size:11px/)
})

test('report escapes HTML from posted text', async () => {
  svc.addUpdate({ company: 'betonga', title: '<img src=x onerror=alert(1)>', period_start: '2026-11-30' })
  const html = renderHtml(await svc.buildReport('2026-11-30', 'betonga'))
  assert.doesNotMatch(html, /<img src=x/)
})

test('scheduler sends each company once per week, only when due', async () => {
  const mon9 = new Date('2026-12-07T08:00:00Z') // Monday 09:00 Berlin
  const sun = new Date('2026-12-13T20:00:00Z') // Sunday after: last complete week is still 30 Nov
  assert.equal(isDue(new Date('2026-12-07T06:00:00Z')), false) // Monday 07:00
  assert.equal(isDue(mon9), true)
  const sent = []
  let failBetonga = true
  const fake = async ({ company, week, kind }) => {
    if (company === 'betonga' && failBetonga) { failBetonga = false; throw new Error('SMTP down') }
    sent.push(`${company} ${week}`)
    getDb().prepare('INSERT INTO reports (company, week_start, kind, recipients, data) VALUES (?, ?, ?, ?, ?)').run(company, week, kind, 'boss@x', '{}')
    return { company, week }
  }
  const quiet = { error() {} }
  await tick(mon9, fake, quiet) // Betonga fails, Wattstone goes out
  assert.deepEqual(sent, ['wattstone 2026-11-30'])
  await tick(new Date('2026-12-07T08:05:00Z'), fake, quiet) // retry: only Betonga
  await tick(new Date('2026-12-09T08:05:00Z'), fake, quiet)
  const both = ['wattstone 2026-11-30', 'betonga 2026-11-30']
  assert.deepEqual(sent, both)
  await tick(sun, fake, quiet)
  assert.deepEqual(sent, both)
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
  const report = await (await fetch(`${base}/api/report?week=2026-11-30&company=betonga`, { headers: h })).json()
  assert.equal(report.week.label, 'Week 49 / 2026')
  assert.equal(report.company_name, 'Betonga GmbH')
  assert.equal((await fetch(`${base}/api/report?week=2026-11-30`, { headers: h })).status, 400)
  const prev = await fetch(`${base}/preview?week=2026-11-30&company=betonga`, { headers: h })
  assert.match(await prev.text(), /Betonga GmbH/)
  const status = await (await fetch(`${base}/api/status`, { headers: h })).json()
  assert.deepEqual(status.reports.wattstone.recipients, ['bm@wattstone.de'])
  assert.deepEqual(status.reports.betonga.recipients, ['bm@betonga.de'])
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
  for (const n of ['list_tasks', 'get_task', 'create_task', 'update_task', 'add_subtasks', 'update_subtask', 'add_comment', 'post_ads_performance', 'post_update', 'add_cost', 'get_weekly_report', 'send_weekly_report']) {
    assert.ok(names.includes(n), n)
  }

  const created = await mcp('/mcp/test-key', { jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'create_task', arguments: { title: 'SEO Texte Holzzaun', company: 'betonga', topic: 'content',
      subtasks: [{ title: 'Keywords' }, { title: 'Texte' }, { title: 'Freigabe' }] } } }, {})
  const task = JSON.parse(created.json.result.content[0].text)
  assert.equal(task.events.at(-1).source, 'claude')
  assert.equal(task.subtasks.length, 3)

  const ticked = await mcp('/mcp', { jsonrpc: '2.0', id: 31, method: 'tools/call',
    params: { name: 'update_subtask', arguments: { id: task.subtasks[0].id, status: 'done', note: 'Liste steht' } } })
  const after = JSON.parse(ticked.json.result.content[0].text)
  assert.equal(after.progress.done, 1)
  assert.equal(after.status, 'in_progress')

  const noSteps = await mcp('/mcp', { jsonrpc: '2.0', id: 32, method: 'tools/call',
    params: { name: 'create_task', arguments: { title: 'x', company: 'wattstone', topic: 'ads', subtasks: [] } } })
  assert.equal(noSteps.json.result.isError, true)

  const ads = await mcp('/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'post_ads_performance', arguments: { company: 'wattstone', channel: 'microsoft_ads', period_start: '2026-11-30', spend: 50, summary: 'Test' } } })
  assert.equal(ads.json.result.isError, undefined)
  const noCompany = await mcp('/mcp', { jsonrpc: '2.0', id: 41, method: 'tools/call',
    params: { name: 'add_cost', arguments: { date: '2026-11-30', category: 'x', amount: 1 } } })
  assert.equal(noCompany.json.result.isError, true)
  const r = await svc.buildReport('2026-11-30', 'wattstone')
  assert.equal(r.spend.ads, 550)

  const bad = await mcp('/mcp', { jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'update_task', arguments: { id: 424242, status: 'done' } } })
  assert.equal(bad.json.result.isError, true)

  assert.equal((await mcp('/mcp/wrong-key', { jsonrpc: '2.0', id: 6, method: 'tools/list' }, {})).status, 401)
})

test('projects: steps drive progress and status, reorder, comments', () => {
  const t = svc.createTask({
    title: 'Betonzaun Produktkatalog 2027', company: 'betonzaun', topic: 'grafik',
    subtasks: ['Bilder auswählen', 'Texte schreiben', { title: 'Layout', note: 'A4 quer' }, 'Freigabe'],
  })
  assert.equal(t.status, 'open')
  assert.deepEqual(t.progress, { done: 0, total: 4, percent: 0, next_step: 'Bilder auswählen' })
  assert.equal(t.subtasks[2].note, 'A4 quer')
  assert.equal(t.company_label, 'Betonga GmbH')
  assert.equal(t.company, 'betonga')

  let u = svc.updateSubtask(t.subtasks[0].id, { status: 'done' })
  assert.equal(u.status, 'in_progress')            // first finished step starts the project
  assert.equal(u.progress.percent, 25)
  assert.equal(u.progress.next_step, 'Texte schreiben')

  u = svc.updateSubtask(t.subtasks[3].id, { move: 'up' })   // Freigabe before Layout
  assert.deepEqual(u.subtasks.map((s) => s.title), ['Bilder auswählen', 'Texte schreiben', 'Freigabe', 'Layout'])
  u = svc.addSubtasks(t.id, ['Druckdaten vorbereiten'], { position: 1 })
  assert.equal(u.subtasks[1].title, 'Druckdaten vorbereiten')
  assert.deepEqual(u.subtasks.map((s) => s.position), [0, 1, 2, 3, 4])

  for (const st of u.subtasks) u = svc.updateSubtask(st.id, { status: 'done' })
  assert.equal(u.status, 'done')                   // all steps done → project done
  assert.ok(u.done_at)
  u = svc.updateSubtask(u.subtasks[4].id, { status: 'open' })
  assert.equal(u.status, 'in_progress')            // reopening a step reopens the project

  u = svc.deleteSubtask(u.subtasks[4].id)
  assert.equal(u.status, 'done')

  const c = svc.addComment(t.id, { body: 'Bitte Mosaik-Motiv aufs Cover', author: 'Fabian', subtask_id: u.subtasks[0].id })
  assert.equal(c.author, 'Fabian')
  assert.equal(svc.getTask(t.id).comments.length, 1)
  assert.throws(() => svc.addComment(t.id, { body: '' }), /body is required/)
  assert.equal(svc.updateComment(c.id, { body: 'Use the mosaic motif on the cover' }).body, 'Use the mosaic motif on the cover')
  assert.throws(() => svc.updateComment(c.id, { body: ' ' }), /body is required/)
  assert.throws(() => svc.createTask({ title: 'x', company: 'acme' }), /company must be/)

  assert.ok(svc.listTasks({ company: 'betonzaun' }).some((x) => x.id === t.id))
  assert.ok(!svc.listTasks({ company: 'wattstone' }).some((x) => x.id === t.id))
})

test('weekly report lists steps finished this week', async () => {
  const t = svc.createTask({ title: 'Winter-Newsletter', company: 'wattstone', topic: 'newsletter', subtasks: ['Konzept', 'Texte'] })
  svc.updateSubtask(t.subtasks[0].id, { status: 'done' })
  const r = await svc.buildReport(dates.localDate(), 'wattstone')
  const row = r.tasks.in_progress.find((x) => x.id === t.id)
  assert.deepEqual(row.steps_done_this_week, ['Konzept'])
  assert.ok(r.tasks.steps_done >= 1)
  const html = renderHtml(r)
  assert.match(html, /Winter-Newsletter/)
  assert.match(html, /50 %/)
})

test('Claude breakdown request and parsing', async () => {
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  const { setClient, breakdownTask } = await import('../src/breakdown.js')
  let sent
  const fakeFetch = async (url, init) => {
    sent = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) }
    const plan = { topic: 'grafik', subtasks: [{ title: 'Bilder auswählen', note: '' }, { title: ' Layout ', note: 'A4' }] }
    return new Response(JSON.stringify({
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(plan) }], usage: { input_tokens: 1, output_tokens: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  setClient(new Anthropic({ apiKey: 'test', fetch: fakeFetch, maxRetries: 0 }))
  const plan = await breakdownTask({ title: 'Betonzaun Produktkatalog 2027', company: 'betonzaun' })
  assert.deepEqual(plan, { topic: 'grafik', subtasks: [{ title: 'Bilder auswählen', note: '' }, { title: 'Layout', note: 'A4' }] })
  assert.match(sent.url, /\/v1\/messages/)
  assert.equal(sent.body.model, 'claude-opus-5-5')
  assert.equal(sent.body.output_config.format.type, 'json_schema')
  assert.equal(sent.body.fallbacks, 'default')
  assert.match(sent.headers.get('anthropic-beta'), /server-side-fallback-2026-07-01/)
  assert.match(sent.body.messages[0].content, /Company: Betonga GmbH/)
})

test('due dates, results and the boss view of the report', async () => {
  const today = dates.localDate()
  const late = svc.createTask({ title: 'Late flyer', company: 'wattstone', due_date: dates.addDays(today, -3), subtasks: ['A', 'B'] })
  assert.equal(late.overdue, true)
  assert.equal(late.due_in_days, -3)
  const soon = svc.createTask({ title: 'Soon newsletter', company: 'wattstone', due_date: dates.addDays(today, 5), subtasks: ['A'] })
  assert.equal(soon.overdue, false)
  const done = svc.updateTask(soon.id, { result: 'Sent to 4,200 subscribers', link: 'https://example.com/nl' })
  assert.equal(done.result, 'Sent to 4,200 subscribers')
  assert.throws(() => svc.updateTask(soon.id, { link: 'javascript:alert(1)' }), /link must start/)

  const r = await svc.buildReport(today, 'wattstone')
  assert.ok(r.tasks.attention.some((t) => t.id === late.id))
  assert.ok(r.tasks.upcoming.some((t) => t.id === soon.id))
  const html = renderHtml(r)
  assert.match(html, /Needs attention/)
  assert.match(html, /overdue by 3 days/)
  assert.match(html, /Coming up/)
  assert.match(html, /Sent to 4,200 subscribers/)
  assert.match(renderText(r), /NEEDS ATTENTION/)
})

test('read-only boss link', async () => {
  const { config } = await import('../src/config.js')
  config.viewToken = 'boss-token'
  assert.equal((await fetch(`${base}/view/wrong/`)).status, 404)
  const redirect = await fetch(`${base}/view/boss-token`, { redirect: 'manual' })
  assert.equal(redirect.status, 302)
  const page = await fetch(`${base}/view/boss-token/`)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /class="readonly"/)
  assert.equal((await fetch(`${base}/view/boss-token/api/tasks`)).status, 200)
  assert.equal((await fetch(`${base}/view/boss-token/api/report?company=betonga&week=2026-11-30`)).status, 200)
  assert.equal((await fetch(`${base}/view/boss-token/logo.png`)).status, 200)
  assert.equal((await fetch(`${base}/view/boss-token/api/tasks`, { method: 'POST', body: '{"title":"x"}' })).status, 403)
  assert.equal((await fetch(`${base}/view/boss-token/api/costs`)).status, 404)
  config.viewToken = ''
  assert.equal((await fetch(`${base}/view/boss-token/`)).status, 404)
})
