import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

// A fake intranet: answers /api/sso/exchange like the real one
const tickets = {
  'owner-ticket': { subject: 'u1', displayName: 'Kate', permissions: ['reports.view', 'reports.manage', 'tasks.assign'] },
  'boss-ticket': { subject: 'u2', displayName: 'Boss', permissions: ['reports.view'] },
  'other-ticket': { subject: 'u3', displayName: 'Someone', permissions: ['tasks.assign'] },
}
const exchanges = []
const intranet = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    const data = JSON.parse(body || '{}')
    exchanges.push({ auth: req.headers.authorization, ...data })
    const user = req.headers.authorization === 'Bearer sso-secret' && data.audience === 'reports' && tickets[data.ticket]
    res.writeHead(user ? 200 : 401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(user || { error: 'SSO-Ticket ungültig' }))
  })
})
await new Promise((r) => intranet.listen(0, '127.0.0.1', r))

process.env.REPORT_SKIP_DOTENV = '1'
process.env.DB_PATH = ':memory:'
process.env.REPORT_API_KEY = 'test-key'
process.env.DASHBOARD_PASSWORD = 'pw'
process.env.PUBLIC_URL = 'http://localhost'
process.env.INTRANET_URL = `http://127.0.0.1:${intranet.address().port}`
process.env.INTRANET_SSO_SECRET = 'sso-secret'

const { createServer } = await import('../src/server.js')
const { makeSession, readSession } = await import('../src/sso.js')

let server, base
before(async () => {
  server = createServer()
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => { server.close(); intranet.close() })

const get = (path, headers = {}) => fetch(base + path, { headers, redirect: 'manual' })
async function signIn(ticket) {
  const res = await get(`/api/auth/wattstone/callback?ticket=${ticket}`)
  return { res, cookie: (res.headers.get('set-cookie') || '').split(';')[0] }
}

test('opening the workspace without a session sends you to the intranet tile', async () => {
  const res = await get('/')
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), `${process.env.INTRANET_URL}/api/sso/launch?app=reports`)
  // Scripts and Claude keep working with the API key; API calls without login are refused
  assert.equal((await get('/api/tasks', { Authorization: 'Bearer test-key' })).status, 200)
  assert.equal((await get('/api/tasks')).status, 401)
})

test('owner (reports.manage) can edit, comments carry their name', async () => {
  const { res, cookie } = await signIn('owner-ticket')
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), '/')
  assert.match(res.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/)
  assert.deepEqual(exchanges.at(-1), { auth: 'Bearer sso-secret', audience: 'reports', ticket: 'owner-ticket' })

  const status = await (await get('/api/status', { Cookie: cookie })).json()
  assert.equal(status.user.name, 'Kate')
  assert.equal(status.user.role, 'edit')

  const created = await fetch(base + '/api/tasks', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'New landing page', company: 'wattstone' }) })
  assert.equal(created.status, 201)
  const task = await created.json()
  const comment = await fetch(base + `/api/tasks/${task.id}/comments`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Draft ready', author: 'Pretender' }) })
  assert.equal((await comment.json()).author, 'Kate')

  // A write from another site is blocked even with the cookie
  const cross = await fetch(base + '/api/tasks', { method: 'POST', headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'x' }) })
  assert.equal(cross.status, 403)
})

test('people with reports.view see everything but cannot change anything', async () => {
  const { cookie } = await signIn('boss-ticket')
  const page = await (await get('/', { Cookie: cookie })).text()
  assert.match(page, /class="readonly"/)
  const tasks = await get('/api/tasks', { Cookie: cookie })
  assert.equal(tasks.status, 200)
  assert.ok((await tasks.json()).length >= 1)
  assert.equal((await (await get('/api/status', { Cookie: cookie })).json()).user.role, 'view')
  const write = await fetch(base + '/api/tasks', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'x' }) })
  assert.equal(write.status, 403)
})

test('no permission, bad or reused tickets and forged cookies are refused', async () => {
  const none = await signIn('other-ticket')
  assert.equal(none.res.status, 403)
  assert.equal(none.cookie, '')
  assert.match(await none.res.text(), /no access to this workspace/)
  assert.equal((await signIn('made-up')).res.status, 401)

  const forged = makeSession({ id: 'u9', name: 'X', role: 'edit' }).replace(/\.[^.]+$/, '.AAAA')
  assert.equal(readSession(`report_session=${forged}`), null)
  assert.equal((await get('/', { Cookie: `report_session=${forged}` })).status, 302)
  const expired = makeSession({ id: 'u1', name: 'Kate', role: 'edit' }, Date.now() - 13 * 3600 * 1000)
  assert.equal(readSession(`report_session=${expired}`), null)
})

test('sign out clears the session and goes back to the intranet', async () => {
  const res = await get('/logout')
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), process.env.INTRANET_URL)
  assert.match(res.headers.get('set-cookie'), /Max-Age=0/)
})
