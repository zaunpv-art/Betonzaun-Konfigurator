import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.REPORT_SKIP_DOTENV = '1'
process.env.DB_PATH = ':memory:'
process.env.PUBLIC_URL = 'http://localhost'
for (const k of Object.keys(process.env)) {
  if (/^(WATTSTONE_|BETONGA_)|^(SHOPIFY_|GOOGLE_ADS_|META_|SMTP_)/.test(k)) delete process.env[k]
}
process.env.SMTP_HOST = 'smtp.test'
const { setTransport, sendReport, buildReports, renderCombinedHtml, renderHtml, combinedSubject } = await import('../src/email.js')
const { getDb } = await import('../src/db.js')

test('two weeks in one e-mail: both headings in order, one send, both recorded', async () => {
  const reports = await buildReports(['2026-12-21', '2026-12-28'], 'wattstone', {})
  const html = renderCombinedHtml(reports, { logoSrc: 'logo.png' })
  const a = html.indexOf('Week 52'); const b = html.indexOf('Week 53')
  assert.ok(a > 0 && b > a, 'week 52 comes before week 53')
  assert.equal((html.match(/Open live view/g) ?? []).length, 1)
  assert.match(combinedSubject(reports), /Week 52 \+ Week 53 \/ 2026$/)
  // the single report still renders as before
  assert.match(renderHtml(reports[0], { logoSrc: 'logo.png' }), /Week 52/)

  const sent = []
  setTransport({ sendMail: async (m) => { sent.push(m); return { messageId: 'x' } } })
  const r = await sendReport({ company: 'wattstone', dates: ['2026-12-21', '2026-12-28'], to: ['boss@example.com'] })
  assert.equal(sent.length, 1)
  assert.equal(r.periods.length, 2)
  assert.match(sent[0].subject, /Week 52 \+ Week 53/)
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM reports').get().n, 2)
})
