import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

process.env.REPORT_SKIP_DOTENV = '1'
process.env.DB_PATH = ':memory:'
process.env.REPORT_API_KEY = 'test-key'
process.env.PUBLIC_URL = 'http://localhost'
process.env.VIEW_TOKEN = 'boss-view-token'
process.env.INTRANET_URL = 'http://127.0.0.1:9'
process.env.INTRANET_SSO_SECRET = 'sso-secret'

const { createServer } = await import('../src/server.js')
const { makeSession } = await import('../src/sso.js')
const { recordSignIn, updatePerson, PERM_IDS } = await import('../src/people.js')

let server, base
before(async () => {
  server = createServer()
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

const KEY = { Authorization: 'Bearer test-key' }
const req = (method, path, body, headers = KEY) => fetch(base + path, {
  method, redirect: 'manual', headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body),
})
const cookie = (id, role) => ({ Cookie: `report_session=${makeSession({ id, name: id, role })}` })
async function tool(name, args = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST', headers: { ...KEY, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const { result } = await res.json()
  return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text)
}

test('only owners reach the office, even with every member permission', async () => {
  recordSignIn({ id: 'own', name: 'Owner', owner: true })
  recordSignIn({ id: 'mem', name: 'Member', owner: false })
  updatePerson('mem', { perms: PERM_IDS })
  for (const path of ['/office', '/api/office']) {
    assert.equal((await req('GET', path, null, cookie('own', 'owner'))).status, 200, path)
    assert.equal((await req('GET', path, null, cookie('mem', 'member'))).status, 403, path)
    assert.equal((await req('GET', path, null, {})).status, 401, path)
    assert.equal((await req('GET', `/view/boss-view-token${path}`, null, {})).status, 404, path)
  }
  assert.equal((await req('PUT', '/api/office/workers/x', { name: 'X', role: 'Y' }, cookie('mem', 'member'))).status, 403)
  assert.equal((await req('POST', '/api/office/save', { kind: 'worker', name: 'X', role: 'Y' }, cookie('mem', 'member'))).status, 403)
})

test('board: add, change, remove, and refuse bad input', async () => {
  assert.equal((await req('PUT', '/api/office/workers/theo', { name: 'Theo', role: 'Designer', extra: 1 })).status, 200)
  assert.equal((await req('PUT', '/api/office/tasks/t1', { title: 'Banner', worker: 'theo', due: '2027-01-04' })).status, 200)
  const t = await (await req('PATCH', '/api/office/tasks/t1', { status: 'review', result: 'Done' })).json()
  assert.deepEqual([t.title, t.status, t.due], ['Banner', 'review', '2027-01-04'])
  const o = await (await req('GET', '/api/office')).json()
  assert.equal(o.workers[0].extra, undefined)
  for (const bad of [{ status: 'nope' }, { due: 'soon' }, { link: 'javascript:alert(1)' }, { title: '' }, { title: 5 }]) {
    assert.equal((await req('PATCH', '/api/office/tasks/t1', bad)).status, 400, JSON.stringify(bad))
  }
  assert.equal((await req('PATCH', '/api/office/tasks/none', { title: 'x' })).status, 404)
  assert.equal((await req('DELETE', '/api/office/tasks/t1')).status, 200)
  assert.equal((await req('DELETE', '/api/office/tasks/t1')).status, 404)
})

test('Claude can read the office and move a task through it', async () => {
  const w = await tool('save_office_worker', { name: 'Iris', role: 'Data analyst', notes: 'Read only' })
  await tool('save_office_handbook', { text: 'Never send without a yes' })
  const t = await tool('save_office_task', { title: 'Weekly figures', worker: w.id })
  assert.equal(t.status, 'todo')
  await tool('save_office_task', { id: t.id, status: 'review', result: 'Figures ready' })
  const o = await tool('get_office')
  assert.equal(o.handbook, 'Never send without a yes')
  assert.deepEqual(o.tasks.map((x) => [x.title, x.status, x.result]), [['Weekly figures', 'review', 'Figures ready']])
  assert.match((await tool('save_office_task', { title: 'x', worker: 'nobody' })).error, /not found/)
})
