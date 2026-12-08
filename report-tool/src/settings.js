/**
 * Report settings (per company) and report plans (per upcoming report).
 *
 * Settings: when and how often the report goes out, which sections it has by default,
 * who gets it and the reminder the day before. Stored in the database and changed in the
 * dashboard or by Claude; the environment only provides the first defaults.
 *
 * Plan: what you or Claude decided for one particular report – e.g. "only ads and the
 * landing page project, with these three highlights". Keyed by company + period.
 */
import { getDb } from './db.js'
import { config } from './config.js'
import { REPORT_COMPANIES, normalizeCompany } from './catalog.js'
import { isDateStr } from './dates.js'
import { InputError } from './errors.js'

const need = (cond, msg) => { if (!cond) throw new InputError(msg) }

/** Sections of a report e-mail, in the order they appear */
export const SECTIONS = [
  { id: 'highlights', label: 'Highlights' },
  { id: 'kpis', label: 'Key numbers (with ▲▼ vs. previous period)' },
  { id: 'attention', label: 'Needs attention (blocked / overdue)' },
  { id: 'sales', label: 'Shop sales' },
  { id: 'spend', label: 'Spend & ads' },
  { id: 'metrics', label: 'Further metrics' },
  { id: 'projects', label: 'Projects & tasks' },
  { id: 'upcoming', label: 'Coming up' },
  { id: 'updates', label: 'Notes & updates' },
]
export const SECTION_IDS = SECTIONS.map((s) => s.id)
/** A report about tasks only */
export const TASK_SECTIONS = ['highlights', 'attention', 'projects', 'upcoming']

export const FREQUENCIES = ['weekly', 'monthly', 'both', 'off']

const emails = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map((e) => String(e).trim()).filter(Boolean)
const emailOk = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)
const int = (v, min, max, name) => {
  const n = Number(v)
  need(Number.isInteger(n) && n >= min && n <= max, `${name} must be a whole number from ${min} to ${max}`)
  return n
}

export function sectionsOk(list, name = 'sections') {
  need(Array.isArray(list), `${name} must be a list`)
  const bad = list.filter((s) => !SECTION_IDS.includes(s))
  need(!bad.length, `unknown section(s): ${bad.join(', ')} – use ${SECTION_IDS.join(', ')}`)
  return SECTION_IDS.filter((s) => list.includes(s))
}

function company(c) {
  const id = normalizeCompany(c)
  need(REPORT_COMPANIES.includes(id), `company must be one of ${REPORT_COMPANIES.join(', ')}`)
  return id
}

function defaults(co) {
  const rc = config.reports[co]
  return {
    frequency: 'weekly',
    weekday: config.schedule.weekday, // 1 Mon … 7 Sun
    hour: config.schedule.hour,
    month_day: 1, // 1–28, or 0 = last day of the month
    sections: [...SECTION_IDS],
    recipients: [...rc.recipients],
    cc: [...rc.cc],
    reminder: { enabled: true, days_before: 1, hour: 10, to: [] }, // empty "to": the owners
  }
}

export function getSettings(c) {
  const co = company(c)
  const row = getDb().prepare('SELECT data, updated_at FROM report_settings WHERE company = ?').get(co)
  const base = defaults(co)
  const saved = row ? JSON.parse(row.data) : {}
  return { company: co, ...base, ...saved, reminder: { ...base.reminder, ...(saved.reminder ?? {}) }, updated_at: row?.updated_at ?? null }
}

export function updateSettings(c, input = {}) {
  const co = company(c)
  const cur = getSettings(co)
  const next = { ...cur }
  if (input.frequency !== undefined) {
    need(FREQUENCIES.includes(input.frequency), `frequency must be one of ${FREQUENCIES.join(', ')}`)
    next.frequency = input.frequency
  }
  if (input.weekday !== undefined) next.weekday = int(input.weekday, 1, 7, 'weekday')
  if (input.hour !== undefined) next.hour = int(input.hour, 0, 23, 'hour')
  if (input.month_day !== undefined) next.month_day = int(input.month_day, 0, 28, 'month_day')
  if (input.sections !== undefined) {
    next.sections = sectionsOk(input.sections)
    need(next.sections.length, 'choose at least one section')
  }
  for (const k of ['recipients', 'cc']) {
    if (input[k] === undefined) continue
    const list = emails(input[k])
    need(list.every(emailOk), `${k}: not a valid e-mail address`)
    need(list.length <= 20, `${k}: at most 20 addresses`)
    next[k] = list
  }
  if (input.reminder !== undefined) {
    const r = { ...cur.reminder }
    if (input.reminder.enabled !== undefined) r.enabled = Boolean(input.reminder.enabled)
    if (input.reminder.days_before !== undefined) r.days_before = int(input.reminder.days_before, 1, 6, 'reminder.days_before')
    if (input.reminder.hour !== undefined) r.hour = int(input.reminder.hour, 0, 23, 'reminder.hour')
    if (input.reminder.to !== undefined) {
      const list = emails(input.reminder.to)
      need(list.every(emailOk), 'reminder.to: not a valid e-mail address')
      r.to = list
    }
    next.reminder = r
  }
  const { company: _c, updated_at: _u, ...data } = next
  getDb().prepare(`INSERT INTO report_settings (company, data) VALUES (?, ?)
    ON CONFLICT(company) DO UPDATE SET data = excluded.data, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(co, JSON.stringify(data))
  return getSettings(co)
}

// ─── Plans for one report ─────────────────────────────────────────────────

const PLAN_KINDS = ['week', 'month']

export function getPlan(c, kind, start) {
  const row = getDb().prepare('SELECT data, source, updated_at FROM report_plans WHERE company = ? AND period_kind = ? AND period_start = ?')
    .get(company(c), kind, start)
  return row ? { ...JSON.parse(row.data), source: row.source, updated_at: row.updated_at } : null
}

/**
 * input: { sections?, highlights?: string[], intro?, task_ids?: number[] | null, clear?: true }
 * Fields left out keep their value; null removes it (back to the settings' default).
 */
export function setPlan(c, kind, start, input = {}, source = 'web') {
  const co = company(c)
  need(PLAN_KINDS.includes(kind), `period must be one of ${PLAN_KINDS.join(', ')}`)
  need(isDateStr(start), 'period start must be YYYY-MM-DD')
  if (input.clear) {
    getDb().prepare('DELETE FROM report_plans WHERE company = ? AND period_kind = ? AND period_start = ?').run(co, kind, start)
    return null
  }
  const cur = getPlan(co, kind, start) ?? {}
  const next = { sections: cur.sections ?? null, highlights: cur.highlights ?? [], intro: cur.intro ?? '', task_ids: cur.task_ids ?? null }
  if (input.sections !== undefined) next.sections = input.sections === null ? null : sectionsOk(input.sections)
  if (input.highlights !== undefined) {
    const list = input.highlights === null ? [] : input.highlights
    need(Array.isArray(list), 'highlights must be a list of short sentences')
    next.highlights = list.map((h) => String(h).trim().slice(0, 300)).filter(Boolean).slice(0, 6)
  }
  if (input.intro !== undefined) next.intro = String(input.intro ?? '').trim().slice(0, 3000)
  if (input.task_ids !== undefined) {
    next.task_ids = input.task_ids === null ? null : input.task_ids.map(Number).filter(Number.isInteger)
  }
  getDb().prepare(`INSERT INTO report_plans (company, period_kind, period_start, data, source) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(company, period_kind, period_start) DO UPDATE SET data = excluded.data, source = excluded.source,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(co, kind, start, JSON.stringify(next), source)
  return getPlan(co, kind, start)
}
