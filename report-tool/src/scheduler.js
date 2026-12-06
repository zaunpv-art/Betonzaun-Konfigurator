/**
 * Sends last week's report once a week (default Monday 08:00 local time),
 * one e-mail per company (Wattstone GmbH → its recipients, Betonga GmbH → its).
 * Checks every few minutes, so a restart or a short outage at 08:00 just
 * means the e-mail goes out a little later – never twice.
 */
import { config } from './config.js'
import { getDb } from './db.js'
import { localClock, previousWeekStart } from './dates.js'
import { sendReport } from './email.js'
import { REPORT_COMPANIES } from './catalog.js'

export function isDue(now = new Date(), { weekday, hour } = config.schedule) {
  const { weekday: wd, hour: h } = localClock(now)
  // From the scheduled hour on the scheduled day until the end of that week
  return wd > weekday || (wd === weekday && h >= hour)
}

/** Companies whose report is due and not sent yet; one failing doesn't stop the other */
export async function tick(now = new Date(), send = sendReport, log = console) {
  if (!isDue(now)) return []
  const week = previousWeekStart(now)
  const sent = []
  for (const company of REPORT_COMPANIES) {
    if (!config.reports[company].recipients.length) continue
    const already = getDb().prepare("SELECT 1 FROM reports WHERE week_start = ? AND kind = 'scheduled' AND company = ?").get(week, company)
    if (already) continue
    try {
      sent.push(await send({ company, week, kind: 'scheduled' }))
    } catch (e) {
      log.error(`[scheduler] ${config.reports[company].name}: sending failed:`, e.message)
    }
  }
  return sent
}

export function startScheduler(log = console) {
  if (!config.schedule.enabled) return log.info('[scheduler] disabled (SCHEDULE_ENABLED=false)')
  const targets = REPORT_COMPANIES.filter((c) => config.reports[c].recipients.length)
  if (!targets.length || !config.smtp.host) {
    return log.warn('[scheduler] not started: set SMTP_HOST (and WATTSTONE_/BETONGA_REPORT_RECIPIENTS) to send the weekly e-mails')
  }
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try {
      for (const r of await tick(new Date(), sendReport, log)) {
        log.info(`[scheduler] sent ${config.reports[r.company].name} ${r.week.label} to ${r.recipients.join(', ')}`)
      }
    } catch (e) {
      log.error('[scheduler] sending failed:', e.message)
    } finally {
      running = false
    }
  }
  run()
  const timer = setInterval(run, 5 * 60 * 1000)
  timer.unref()
  log.info(`[scheduler] weekly reports: weekday ${config.schedule.weekday}, ${config.schedule.hour}:00 ${config.timeZone} → ` +
    targets.map((c) => `${config.reports[c].name}: ${config.reports[c].recipients.join(', ')}`).join(' | '))
}
