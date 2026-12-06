/**
 * npm run send-weekly            → e-mail last week's report now (e.g. from cron)
 * npm run send-weekly -- 2026-11-30 --to someone@example.de
 * npm run preview [-- 2026-11-30] → write the e-mail as HTML to data/preview.html
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { ROOT } from './config.js'
import { buildReport } from './service.js'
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
} else {
  console.error('Usage: node src/cli.js send|preview [YYYY-MM-DD] [--to a@b.de,c@d.de]')
  process.exit(1)
}
