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
  assert.equal(status.user.role, 'owner')
  assert.ok(status.user.perms.includes('people'))

  const created = await fetch(base + '/api/tasks', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'New landing page', company: 'wattstone' }) })
  assert.equal(created.status, 201)
  const task = await created.json()
  const comment = await fetch(base + `/api/tasks/${task.id}/comments`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Draft ready', author: 'Pretender' }) })
  assert.equal((await comment.json()).author, 'Kate')

  // A write from another site is blocked even with the cookie
  const cross = await fetch(base + '/api/tasks', { method: 'POST', headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'x' }) })
  assert.equal(cross.status, 403)
})

test('new members (reports.view) see everything but cannot change anything', async () => {
  const { cookie } = await signIn('boss-ticket')
  const page = await (await get('/', { Cookie: cookie })).text()
  assert.match(page, /<body data-theme="neutral" class="member readonly">/)
  const tasks = await get('/api/tasks', { Cookie: cookie })
  assert.equal(tasks.status, 200)
  assert.ok((await tasks.json()).length >= 1)
  assert.equal((await (await get('/api/status', { Cookie: cookie })).json()).user.role, 'member')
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

test('owner sets what each member may do; files and comments follow the rules', async () => {
  const owner = (await signIn('owner-ticket')).cookie
  const boss = (await signIn('boss-ticket')).cookie
  const json = { 'Content-Type': 'application/json' }
  const call = (cookie, method, path, body, headers = json) =>
    fetch(base + path, { method, headers: { Cookie: cookie, ...headers }, body: body === undefined ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body)) })

  // Only owners see and manage people
  assert.equal((await call(boss, 'GET', '/api/people')).status, 403)
  const list = await (await call(owner, 'GET', '/api/people')).json()
  assert.deepEqual(list.people.map((p) => [p.name, p.owner, p.perms.length]), [['Kate', true, 7], ['Boss', false, 0]])
  assert.equal((await call(owner, 'PUT', '/api/people/u1', { perms: [] })).status, 400) // owners: in the intranet
  assert.equal((await call(owner, 'PUT', '/api/people/u2', { perms: ['nope'] })).status, 400)

  const task = await (await call(owner, 'POST', '/api/tasks', { title: 'Brochure', company: 'betonga' })).json()
  assert.equal((await call(boss, 'POST', `/api/tasks/${task.id}/comments`, { body: 'hi' })).status, 403)

  // Let the boss comment and upload, nothing else
  const p = await (await call(owner, 'PUT', '/api/people/u2', { perms: ['files', 'comment'] })).json()
  assert.deepEqual(p.perms, ['comment', 'files'])
  const page = await (await get('/', { Cookie: boss })).text()
  assert.match(page, /class="member can-comment can-files"/)
  const c = await (await call(boss, 'POST', `/api/tasks/${task.id}/comments`, { body: 'Looks good' })).json()
  assert.equal(c.author, 'Boss')
  assert.equal((await call(boss, 'PATCH', `/api/comments/${c.id}`, { body: 'Looks great' })).status, 200) // own comment
  const kateComment = await (await call(owner, 'POST', `/api/tasks/${task.id}/comments`, { body: 'Thanks' })).json()
  assert.equal((await call(boss, 'DELETE', `/api/comments/${kateComment.id}`)).status, 403) // someone else's
  assert.equal((await call(boss, 'PATCH', `/api/tasks/${task.id}`, { title: 'x' })).status, 403)
  assert.equal((await call(boss, 'POST', '/api/tasks', { title: 'x' })).status, 403)
  assert.equal((await call(boss, 'PUT', '/api/report-settings/betonga', { hour: 9 })).status, 403)

  // Files
  const pdf = Buffer.from('%PDF-1.4 test')
  const up = await call(boss, 'POST', `/api/tasks/${task.id}/files`, pdf, { 'X-Filename': encodeURIComponent('Entwurf Broschüre.pdf') })
  assert.equal(up.status, 201)
  const file = await up.json()
  assert.equal(file.name, 'Entwurf Broschüre.pdf')
  assert.equal(file.uploaded_by, 'Boss')
  const dl = await call(owner, 'GET', `/api/files/${file.id}`)
  assert.equal(dl.headers.get('content-type'), 'application/pdf')
  assert.match(dl.headers.get('content-disposition'), /inline; filename\*=UTF-8''Entwurf%20Brosch%C3%BCre\.pdf/)
  assert.equal(Buffer.from(await dl.arrayBuffer()).toString(), '%PDF-1.4 test')
  const html = await call(owner, 'POST', `/api/tasks/${task.id}/files`, Buffer.from('<script>'), { 'X-Filename': 'x.html' })
  assert.equal(html.status, 400)
  const ownerFile = await (await call(owner, 'POST', `/api/tasks/${task.id}/files`, Buffer.from('a,b'), { 'X-Filename': 'figures.csv' })).json()
  const csv = await call(boss, 'GET', `/api/files/${ownerFile.id}`)
  assert.match(csv.headers.get('content-disposition'), /^attachment/)
  assert.match(csv.headers.get('content-security-policy'), /sandbox/)
  assert.equal((await call(boss, 'DELETE', `/api/files/${ownerFile.id}`)).status, 403)
  assert.equal((await call(boss, 'DELETE', `/api/files/${file.id}`)).status, 200)
  const full = await (await call(owner, 'GET', `/api/tasks/${task.id}`)).json()
  assert.deepEqual(full.files.map((f) => f.name), ['figures.csv'])

  // Blocking takes effect at once, also for an open session
  await call(owner, 'PUT', '/api/people/u2', { blocked: true })
  assert.equal((await call(boss, 'GET', '/api/tasks')).status, 403)
  assert.equal((await signIn('boss-ticket')).res.status, 403)
  await call(owner, 'PUT', '/api/people/u2', { blocked: false, perms: [] })
  assert.equal((await call(owner, 'DELETE', `/api/tasks/${task.id}`)).status, 200)
})
