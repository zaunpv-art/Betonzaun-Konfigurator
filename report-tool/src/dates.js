/**
 * Report weeks run Monday to Sunday in the company's time zone.
 * Dates are passed around as 'YYYY-MM-DD' strings in that zone.
 */
import { config } from './config.js'

const DAY = 24 * 60 * 60 * 1000

/** 'YYYY-MM-DD' of an instant, in the configured time zone */
export function localDate(instant = new Date(), timeZone = config.timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(instant)
}

/** Weekday 1 (Mon) … 7 (Sun) and hour of an instant in the configured zone */
export function localClock(instant = new Date(), timeZone = config.timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(instant)
  const wd = parts.find((p) => p.type === 'weekday').value
  const hour = Number(parts.find((p) => p.type === 'hour').value)
  return { weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(wd) + 1, hour }
}

export function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00Z`)
  return new Date(d.getTime() + days * DAY).toISOString().slice(0, 10)
}

/** Monday of the week that contains dateStr */
export function weekStart(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`)
  const dow = (d.getUTCDay() + 6) % 7 // Mon = 0
  return addDays(dateStr, -dow)
}

/** The last complete week before the instant (what the Monday e-mail reports on) */
export function previousWeekStart(instant = new Date()) {
  return addDays(weekStart(localDate(instant)), -7)
}

/** ISO 8601 week number and year of a date */
export function isoWeek(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`)
  const thursday = new Date(d.getTime() + (3 - ((d.getUTCDay() + 6) % 7)) * DAY)
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1)
  return { week: Math.ceil(((thursday - yearStart) / DAY + 1) / 7), year: thursday.getUTCFullYear() }
}

/** UTC offset like '+01:00' of the configured zone at local midnight of dateStr */
export function zoneOffset(dateStr, timeZone = config.timeZone) {
  const probe = new Date(`${dateStr}T00:00:00Z`)
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(probe).find((p) => p.type === 'timeZoneName').value // 'GMT+01:00' or 'GMT'
  return name === 'GMT' ? '+00:00' : name.slice(3)
}

/** Local midnight of dateStr as an ISO timestamp with offset */
export function localMidnightISO(dateStr) {
  return `${dateStr}T00:00:00${zoneOffset(dateStr)}`
}

/** { start, end (inclusive Sunday), label } for the week starting at start */
export function describeWeek(start) {
  const end = addDays(start, 6)
  const { week, year } = isoWeek(start)
  const fmt = (s) => s.split('-').reverse().join('/')
  return { start, end, label: `Week ${week} / ${year}`, range: `${fmt(start)} – ${fmt(end)}` }
}

export function isDateStr(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s))
}

// ─── Report periods: a week, a calendar month or any range ─────────────────

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const dmy = (s) => s.split('-').reverse().join('/')

/** Last day of the month that contains dateStr */
export function monthEnd(dateStr) {
  const [y, m] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

export function describeMonth(dateStr) {
  const start = `${dateStr.slice(0, 7)}-01`
  const end = monthEnd(start)
  const [y, m] = start.split('-').map(Number)
  return { start, end, label: `${MONTHS[m - 1]} ${y}`, range: `${dmy(start)} – ${dmy(end)}` }
}

export function describeRange(from, to) {
  return { start: from, end: to, label: `${dmy(from)} – ${dmy(to)}`, range: `${dmy(from)} – ${dmy(to)}` }
}

export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY)

/**
 * { kind: 'week'|'month'|'custom', start, end, label, range, days }
 * week/month: the one containing `date`; custom: from…to (inclusive).
 */
export function makePeriod(kind = 'week', { date, from, to } = {}) {
  if (kind === 'month') return { kind, ...describeMonth(date), days: daysBetween(`${date.slice(0, 7)}-01`, monthEnd(date)) + 1 }
  if (kind === 'custom') return { kind, ...describeRange(from, to), days: daysBetween(from, to) + 1 }
  const start = weekStart(date)
  return { kind: 'week', ...describeWeek(start), days: 7 }
}

/** The period right before: last week, last month, or the same number of days before */
export function previousPeriod(p) {
  if (p.kind === 'month') return makePeriod('month', { date: addDays(p.start, -1) })
  if (p.kind === 'custom') return makePeriod('custom', { from: addDays(p.start, -p.days), to: addDays(p.start, -1) })
  return makePeriod('week', { date: addDays(p.start, -7) })
}

/** Weekday (1 Mon … 7 Sun) of a 'YYYY-MM-DD' */
export const weekdayOf = (dateStr) => ((new Date(`${dateStr}T12:00:00Z`).getUTCDay() + 6) % 7) + 1
