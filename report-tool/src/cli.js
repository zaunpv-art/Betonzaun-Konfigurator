/**
 * npm run send-weekly                       → e-mail last week's reports of both companies now
 * npm run send-weekly -- betonga 2026-11-30 --to someone@example.de
 * npm run preview [-- wattstone|betonga] [-- 2026-11-30] → data/preview-<company>.html
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { ROOT } from './config.js'
import { buildReport } from './service.js'
import { renderHtml, sendReport } from './email.js'
import { REPORT_COMPANIES, normalizeCompany } from './catalog.js'

const [cmd, ...args] = process.argv.slice(2)
const week = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a))
const toIdx = args.indexOf('--to')
const to = toIdx >= 0 ? args[toIdx + 1]?.split(',') : undefined
const named = args.map(normalizeCompany).filter((a) => REPORT_COMPANIES.includes(a))
const companies = named.length ? named : REPORT_COMPANIES

if (cmd === 'send') {
  for (const company of companies) {
    const r = await sendReport({ company, week, to, kind: to ? 'manual' : 'scheduled' })
    console.log(`Sent ${company} ${r.week.label} to ${r.recipients.join(', ')}`)
  }
} else if (cmd === 'preview') {
  for (const company of companies) {
    const file = path.join(ROOT, 'data', `preview-${company}.html`)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, renderHtml(await buildReport(week, company)))
    console.log(`Preview written to ${file}`)
  }
} else {
  console.error('Usage: node src/cli.js send|preview [wattstone|betonga] [YYYY-MM-DD] [--to a@b.de,c@d.de]')
  process.exit(1)
}
