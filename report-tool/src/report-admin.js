/**
 * Report settings and plans as the API and Claude see them: the saved settings
 * plus when the next reports go out, and plans addressed by any date in the period.
 */
import { addDays, isDateStr, localDate, makePeriod } from './dates.js'
import { InputError } from './errors.js'
import { REPORT_COMPANIES } from './catalog.js'
import { SECTIONS, getPlan, getSettings, setPlan, updateSettings } from './settings.js'
import { describeSchedule, reminderRecipients, sendAtText, slots } from './scheduler.js'

const KINDS = { weekly: ['week'], monthly: ['month'], both: ['week', 'month'], off: [] }

/** Settings plus the next scheduled reports and who gets the reminder */
export function getReportSettings(company) {
  const s = getSettings(company)
  const now = new Date()
  const upcoming = KINDS[s.frequency].map((kind) => {
    const { next } = slots(kind, s, now)
    const remind = addDays(next.date, -s.reminder.days_before)
    return {
      period: kind, covers: next.period.label, start: next.period.start, end: next.period.end,
      sends: sendAtText(next.date, s.hour, now),
      reminder: s.reminder.enabled ? sendAtText(remind, s.reminder.hour, now) : null,
    }
  })
  return { ...s, schedule: describeSchedule(company), upcoming, reminder_goes_to: reminderRecipients(s), sections_available: SECTIONS }
}

export function updateReportSettings(company, input) {
  updateSettings(company, input)
  return getReportSettings(company)
}

/** The period a plan is for: the one containing `date`, or else the next scheduled one of that kind */
function planPeriod(company, kind = 'week', date) {
  if (!['week', 'month'].includes(kind)) throw new InputError('period must be week or month')
  if (date !== undefined && date !== null && date !== '') {
    if (!isDateStr(date)) throw new InputError('date must be YYYY-MM-DD')
    return makePeriod(kind, { date })
  }
  const s = getSettings(company)
  return slots(kind, s, new Date()).next?.period ?? makePeriod(kind, { date: localDate() })
}

export function getReportPlan({ company, period, date } = {}) {
  if (!REPORT_COMPANIES.includes(company)) throw new InputError(`company must be one of ${REPORT_COMPANIES.join(', ')}`)
  const p = planPeriod(company, period, date)
  return { company, period: p, plan: getPlan(company, p.kind, p.start) }
}

/** input: { company, period?, date?, sections?, highlights?, intro?, task_ids?, clear? } */
export function planReport({ company, period, date, ...input } = {}, source = 'web') {
  if (!REPORT_COMPANIES.includes(company)) throw new InputError(`company must be one of ${REPORT_COMPANIES.join(', ')}`)
  const p = planPeriod(company, period, date)
  return { company, period: p, plan: setPlan(company, p.kind, p.start, input, source) }
}
