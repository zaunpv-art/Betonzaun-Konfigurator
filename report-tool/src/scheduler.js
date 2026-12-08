/**
 * Sends each company's report on the day and hour set in its report settings
 * (weekly, monthly or both), and a reminder e-mail a day (or N days) before.
 *
 * Weekly on Fri–Sun: the report covers the week that is ending; Mon–Thu: last week.
 * Monthly on day 0 (= last day of the month): that month; on day N: last month.
 *
 * Checks every few minutes, so a restart or a short outage just means the e-mail
 * goes out a little later – never twice (sent reports and reminders are recorded).
 * A slot more than two days late, or one that had already passed when the settings
 * were changed, is skipped rather than sent out of the blue.
 */
import { config } from './config.js'
import { getDb } from './db.js'
import { localDate, localMidnightISO, addDays, monthEnd, makePeriod, weekdayOf } from './dates.js'
import { sendReport, sendReminder } from './email.js'
import { REPORT_COMPANIES } from './catalog.js'
import { getSettings } from './settings.js'

const HOUR = 60 * 60 * 1000
const GRACE = 2 * 24 * HOUR
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const KIND = { week: 'scheduled', month: 'scheduled_month' }

/** The instant a local date + hour stands for */
const at = (date, hour) => Date.parse(localMidnightISO(date)) + hour * HOUR

const kindsFor = (frequency) => ({ weekly: ['week'], monthly: ['month'], both: ['week', 'month'] })[frequency] ?? []

/** Candidate send dates around today, oldest first */
function slotDates(kind, s, today) {
  if (kind === 'week') {
    const d = addDays(today, s.weekday - weekdayOf(today))
    return [addDays(d, -7), d, addDays(d, 7)]
  }
  const [y, m] = today.split('-').map(Number)
  return [-1, 0, 1].map((k) => {
    const first = new Date(Date.UTC(y, m - 1 + k, 1)).toISOString().slice(0, 10)
    return s.month_day === 0 ? monthEnd(first) : `${first.slice(0, 8)}${String(s.month_day).padStart(2, '0')}`
  })
}

/** The period a report sent on `date` covers */
export function periodFor(kind, s, date) {
  if (kind === 'week') return makePeriod('week', { date: s.weekday >= 5 ? date : addDays(date, -7) })
  return makePeriod('month', { date: s.month_day === 0 ? date : addDays(`${date.slice(0, 8)}01`, -1) })
}

/** { last, next }: the latest send time at or before now and the first after it, each { date, time, period } */
export function slots(kind, s, now = new Date()) {
  const all = slotDates(kind, s, localDate(now)).map((date) => ({ date, time: at(date, s.hour), period: periodFor(kind, s, date) }))
  const t = now.getTime()
  return { last: all.filter((x) => x.time <= t).at(-1) ?? null, next: all.find((x) => x.time > t) ?? null }
}

/** Is a weekly report due (within the grace window) for this weekday / hour? */
export function isDue(now = new Date(), { weekday, hour } = config.schedule) {
  const { last } = slots('week', { weekday, hour }, now)
  return Boolean(last && now.getTime() - last.time < GRACE)
}

/** "tomorrow, Sunday 13/12 at 18:00" */
export function sendAtText(date, hour, now = new Date()) {
  const days = Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${localDate(now)}T12:00:00Z`)) / (24 * HOUR))
  const when = `${DAYS[weekdayOf(date) - 1]} ${date.slice(8, 10)}/${date.slice(5, 7)} at ${String(hour).padStart(2, '0')}:00`
  return days === 0 ? `today, ${when}` : days === 1 ? `tomorrow, ${when}` : when
}

/** Reminder recipients: the settings, else the owners who have signed in, else REPORT_REMINDER_TO */
export function reminderRecipients(s) {
  if (s.reminder.to.length) return s.reminder.to
  const owners = getDb().prepare("SELECT email FROM people WHERE owner = 1 AND blocked = 0 AND email != '' ORDER BY first_seen").all().map((r) => r.email)
  return owners.length ? owners : config.schedule.reminderTo
}

const sentAlready = (company, kind, start) =>
  getDb().prepare('SELECT 1 FROM reports WHERE company = ? AND week_start = ? AND kind = ?').get(company, start, KIND[kind])

/**
 * Send whatever is due now: scheduled reports (one failing company doesn't stop the other)
 * and reminders. Returns the reports sent.
 */
export async function tick(now = new Date(), send = sendReport, log = console, remind = sendReminder) {
  const sent = []
  const t = now.getTime()
  for (const company of REPORT_COMPANIES) {
    const s = getSettings(company)
    if (!s.recipients.length) continue
    const changed = s.updated_at ? Date.parse(s.updated_at) : 0
    for (const kind of kindsFor(s.frequency)) {
      const { last, next } = slots(kind, s, now)

      if (last && t - last.time < GRACE && last.time >= changed && !sentAlready(company, kind, last.period.start)) {
        try {
          sent.push(await send({ company, week: last.period.start, date: last.period.start, period: kind, kind: KIND[kind] }))
        } catch (e) {
          log.error(`[scheduler] ${config.reports[company].name}: sending failed:`, e.message)
        }
      }

      if (!s.reminder.enabled || !next) continue
      const remindAt = at(addDays(next.date, -s.reminder.days_before), s.reminder.hour)
      if (t < remindAt || t >= next.time) continue
      const done = getDb().prepare('SELECT 1 FROM reminders WHERE company = ? AND period_kind = ? AND period_start = ?')
        .get(company, kind, next.period.start)
      if (done) continue
      const to = reminderRecipients(s)
      if (!to.length) {
        log.warn?.(`[scheduler] ${config.reports[company].name}: no one to remind – set a reminder address in the report settings`)
        continue
      }
      try {
        await remind({ company, period: kind, date: next.period.start, to, sendAt: sendAtText(next.date, s.hour, now) })
        getDb().prepare('INSERT OR IGNORE INTO reminders (company, period_kind, period_start, recipients) VALUES (?, ?, ?, ?)')
          .run(company, kind, next.period.start, to.join(', '))
        log.info?.(`[scheduler] reminded ${to.join(', ')}: ${config.reports[company].name} ${next.period.label} goes out ${sendAtText(next.date, s.hour, now)}`)
      } catch (e) {
        log.error(`[scheduler] ${config.reports[company].name}: reminder failed:`, e.message)
      }
    }
  }
  return sent
}

/** One line per company for the start-up log and the dashboard */
export function describeSchedule(company) {
  const s = getSettings(company)
  if (s.frequency === 'off') return 'off'
  const parts = []
  const hh = `${String(s.hour).padStart(2, '0')}:00`
  if (s.frequency !== 'monthly') parts.push(`weekly on ${DAYS[s.weekday - 1]} ${hh}`)
  if (s.frequency !== 'weekly') parts.push(`monthly on ${s.month_day === 0 ? 'the last day' : `day ${s.month_day}`} ${hh}`)
  return `${parts.join(' and ')} → ${s.recipients.join(', ') || 'nobody'}`
}

export function startScheduler(log = console) {
  if (!config.schedule.enabled) return log.info('[scheduler] disabled (SCHEDULE_ENABLED=false)')
  if (!config.smtp.host) return log.warn('[scheduler] not started: set SMTP_HOST to send the report e-mails')
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try {
      for (const r of await tick(new Date(), sendReport, log)) {
        log.info(`[scheduler] sent ${config.reports[r.company].name} ${r.period.label} to ${r.recipients.join(', ')}`)
      }
    } catch (e) {
      log.error('[scheduler] failed:', e.message)
    } finally {
      running = false
    }
  }
  run()
  const timer = setInterval(run, 5 * 60 * 1000)
  timer.unref()
  log.info(`[scheduler] reports (${config.timeZone}): ` +
    REPORT_COMPANIES.map((c) => `${config.reports[c].name}: ${describeSchedule(c)}`).join(' | '))
}
