/**
 * Sends last week's report once a week (default Monday 08:00 local time).
 * Checks every few minutes, so a restart or a short outage at 08:00 just
 * means the e-mail goes out a little later – never twice.
 */
import { config } from './config.js'
import { getDb } from './db.js'
import { localClock, previousWeekStart } from './dates.js'
import { sendReport } from './email.js'

export function isDue(now = new Date(), { weekday, hour } = config.schedule) {
  const { weekday: wd, hour: h } = localClock(now)
  // From the scheduled hour on the scheduled day until the end of that week
  return wd > weekday || (wd === weekday && h >= hour)
}

export async function tick(now = new Date(), send = sendReport) {
  if (!isDue(now)) return null
  const week = previousWeekStart(now)
  const already = getDb().prepare("SELECT 1 FROM reports WHERE week_start = ? AND kind = 'scheduled'").get(week)
  if (already) return null
  return send({ week, kind: 'scheduled' })
}

export function startScheduler(log = console) {
  if (!config.schedule.enabled) return log.info('[scheduler] disabled (SCHEDULE_ENABLED=false)')
  if (!config.recipients.length || !config.smtp.host) {
    return log.warn('[scheduler] not started: set SMTP_HOST and REPORT_RECIPIENTS to send the weekly e-mail')
  }
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try {
      const sent = await tick()
      if (sent) log.info(`[scheduler] sent ${sent.week.label} to ${sent.recipients.join(', ')}`)
    } catch (e) {
      log.error('[scheduler] sending failed:', e.message)
    } finally {
      running = false
    }
  }
  run()
  const timer = setInterval(run, 5 * 60 * 1000)
  timer.unref()
  log.info(`[scheduler] weekly report: weekday ${config.schedule.weekday}, ${config.schedule.hour}:00 ${config.timeZone} → ${config.recipients.join(', ')}`)
}
