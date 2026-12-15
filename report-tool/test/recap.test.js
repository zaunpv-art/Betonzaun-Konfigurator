import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.REPORT_SKIP_DOTENV = '1'
process.env.DB_PATH = ':memory:'
process.env.PUBLIC_URL = 'http://localhost'
process.env.RECAP_TO = 'boss@example.com'
for (const k of Object.keys(process.env)) {
  if (/^(WATTSTONE_|BETONGA_)|^(SHOPIFY_|GOOGLE_ADS_|META_|SMTP_)/.test(k)) delete process.env[k]
}

process.env.SMTP_HOST = 'smtp.test'
const svc = await import('../src/service.js')
const { getDb } = await import('../src/db.js')
const { setTransport } = await import('../src/email.js')
const recap = await import('../src/recap.js')
const { localDate, addDays } = await import('../src/dates.js')

test('recap: done steps, new projects, next steps and sending', async () => {
  const a = svc.createTask({ title: 'Catalogue 2027', company: 'betonga', subtasks: ['Collect products', 'Layout', 'Print'] })
  const b = svc.createTask({ title: 'Old project', company: 'wattstone', subtasks: ['Step one', 'Step two'] })
  // b is older and its step was done 5 days ago: not in a 2-day recap
  const old = new Date(Date.now() - 5 * 864e5).toISOString()
  getDb().prepare('UPDATE tasks SET created_at = ? WHERE id = ?').run(old, b.id)
  svc.updateSubtask(b.subtasks[0].id, { status: 'done' })
  getDb().prepare('UPDATE subtasks SET done_at = ? WHERE id = ?').run(old, b.subtasks[0].id)
  svc.updateSubtask(a.subtasks[0].id, { status: 'done' })
  svc.addComment(a.id, { body: 'Products list is ready', author: 'Lena' })

  const r = recap.buildRecap({ days: 2, intro: 'Quick update', next: '- Ask the printer for prices\n' })
  assert.equal(r.period.days, 2)
  assert.equal(r.period.to, localDate())
  assert.equal(r.period.from, addDays(localDate(), -1))
  assert.equal(r.period.label, 'Last 2 days recap')
  assert.deepEqual(r.stats, { steps_done: 1, projects_done: 0, projects_new: 1, running: 2, comments: 1 })
  assert.deepEqual(r.done.map((d) => d.title), ['Catalogue 2027'])
  assert.deepEqual(r.done[0].steps, ['Collect products'])
  assert.equal(r.done[0].comments[0].body, 'Products list is ready')
  assert.deepEqual(r.next, ['Ask the printer for prices'])
  assert.equal(r.up_next[0].next_step, 'Layout') // worked-on project first
  assert.equal(recap.buildRecap({ days: 7 }).stats.steps_done, 2)
  assert.equal(recap.buildRecap({ days: 2, company: 'wattstone' }).done.length, 0)
  assert.throws(() => recap.buildRecap({ days: 0 }), /days must be/)

  const html = recap.renderRecapHtml(r)
  assert.match(html, /What's going on/)
  assert.match(html, /recap-doodle\.gif/)
  assert.match(html, /Collect products/)
  assert.match(html, /Ask the printer for prices/)
  assert.match(recap.renderRecapText(r), /✓ Collect products/)
  assert.match(recap.recapSubject(r), /^What's going on – Last 2 days .*1 step done, 1 new$/)

  const sent = []
  setTransport({ sendMail: async (m) => { sent.push(m); return { messageId: 'x' } } })
  assert.deepEqual(recap.recapRecipients(), ['boss@example.com'])
  const res = await recap.sendRecap({ days: 2 })
  assert.deepEqual(res.recipients, ['boss@example.com'])
  assert.equal(sent[0].attachments[0].cid, 'doodle@recap')
  assert.match(sent[0].html, /cid:doodle@recap/)
  await recap.sendRecap({ days: 1, to: ['other@example.com'] })
  assert.deepEqual(recap.recapRecipients(), ['other@example.com']) // last used
  assert.equal(recap.buildRecap({ since_last: true }).period.label.startsWith('Since the last recap'), true)
  await assert.rejects(recap.sendRecap({ to: ['not an address'] }), /e-mail addresses/)
})
