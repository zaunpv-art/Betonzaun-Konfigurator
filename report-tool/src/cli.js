/**
 * npm run send-weekly            → e-mail last week's report now (e.g. from cron)
 * npm run send-weekly -- 2026-11-30 --to someone@example.de
 * npm run preview [-- 2026-11-30] → write the e-mail as HTML to data/preview.html
 * npm run import-history        → past work from the invoices as finished projects
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { ROOT } from './config.js'
import { readFileSync } from 'node:fs'
import { buildReport, createTask, listTasks } from './service.js'
import { renderHtml, sendReport } from './email.js'

const [cmd, ...args] = process.argv.slice(2)
const week = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a))
const toIdx = args.indexOf('--to')
const to = toIdx >= 0 ? args[toIdx + 1]?.split(',') : undefined

if (cmd === 'send') {
  const r = await sendReport({ week, to, kind: to ? 'manual' : 'scheduled' })
  console.log(`Sent ${r.week.label} to ${r.recipients.join(', ')}`)
} else if (cmd === 'preview') {
  const file = path.join(ROOT, 'data', 'preview.html')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, renderHtml(await buildReport(week)))
  console.log(`Preview written to ${file}`)
} else if (cmd === 'import-history') {
  // Past work from the invoices as finished projects (skips titles that already exist)
  const items = JSON.parse(readFileSync(new URL('./data/history.json', import.meta.url), 'utf8'))
  const existing = new Set(listTasks().map((t) => t.title))
  let n = 0
  for (const it of items) {
    if (existing.has(it.title)) continue
    const t = createTask({ ...it, status: 'done', note: 'Aus Rechnung importiert',
      subtasks: it.subtasks.map((title) => ({ title, status: 'done' })) }, 'import')
    // Unknown completion date: keep it out of "this week" in the report
    const { getDb } = await import('./db.js')
    getDb().prepare('UPDATE tasks SET done_at = NULL WHERE id = ?').run(t.id)
    getDb().prepare('UPDATE subtasks SET done_at = NULL WHERE task_id = ?').run(t.id)
    n++
  }
  console.log(`Imported ${n} finished projects (${items.length - n} already there)`)
} else {
  console.error('Usage: node src/cli.js send|preview|import-history [YYYY-MM-DD] [--to a@b.de,c@d.de]')
  process.exit(1)
}
