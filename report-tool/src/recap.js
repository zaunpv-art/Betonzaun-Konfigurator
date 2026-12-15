/**
 * "What's going on": a short recap e-mail of the last few days for the boss –
 * what was done, what's next, what's running – sent by hand whenever it suits
 * (from the dashboard or by Claude), not on a schedule.
 *
 * The period is either the last N days (1 = today), a from/to range, or
 * everything since the last recap was sent.
 */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { config } from './config.js'
import { getDb } from './db.js'
import { addDays, daysBetween, isDateStr, localDate, localMidnightISO } from './dates.js'
import { InputError } from './errors.js'
import { COMPANIES, normalizeCompany } from './catalog.js'
import { listTasks } from './service.js'
import { sendMail } from './email.js'

const need = (cond, msg) => { if (!cond) throw new InputError(msg) }
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const emailOk = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)
const at = (iso) => (iso ? Date.parse(iso) : NaN)

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayName = (d) => WEEKDAYS[(new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7]
const dm = (d) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`
const dmy = (d) => d.split('-').reverse().join('/')
/** "Tue 15 Dec 2026", "Mon 14 – Tue 15 Dec 2026", "Mon 30 Nov – Tue 15 Dec 2026" */
function rangeText(from, to) {
  const y = to.slice(0, 4)
  if (from === to) return `${dayName(to)} ${dm(to)} ${y}`
  const left = from.slice(0, 7) === to.slice(0, 7) ? `${dayName(from)} ${Number(from.slice(8))}`
    : `${dayName(from)} ${dm(from)}${from.slice(0, 4) !== y ? ' ' + from.slice(0, 4) : ''}`
  return `${left} – ${dayName(to)} ${dm(to)} ${y}`
}

/** The last recap sent (optionally for one company) */
export function lastRecap(company = '') {
  return getDb().prepare('SELECT id, company, since, until, recipients, subject, sent_at FROM recaps WHERE company = ? ORDER BY id DESC LIMIT 1')
    .get(company) ?? null
}

export function sentRecaps(limit = 10) {
  return getDb().prepare('SELECT id, company, since, until, recipients, subject, sent_at FROM recaps ORDER BY id DESC LIMIT ?').all(limit)
}

/** Who the recap goes to by default: whoever got the last one, else RECAP_TO */
export function recapRecipients() {
  const last = getDb().prepare('SELECT recipients FROM recaps ORDER BY id DESC LIMIT 1').get()
  return last ? last.recipients.split(/,\s*/).filter(Boolean) : config.recapTo
}

/**
 * The period as instants.
 *   days: last N days including today (1 = today)   from/to: dates (inclusive)
 *   since_last: everything since the last recap was sent (falls back to 2 days)
 */
function recapPeriod({ days, from, to, since_last: sinceLast } = {}, company, now = new Date()) {
  const today = localDate(now)
  const last = sinceLast ? lastRecap(company) : null
  if (last) {
    const fromDate = localDate(new Date(last.sent_at))
    return {
      from: fromDate, to: today, days: daysBetween(fromDate, today) + 1,
      since: last.sent_at, until: now.toISOString(),
      label: `Since the last recap (${dayName(fromDate)} ${dm(fromDate)})`, range: rangeText(fromDate, today),
    }
  }
  if (from || to) {
    to = to || today
    from = from || to
    need(isDateStr(from) && isDateStr(to), 'from and to must be YYYY-MM-DD')
    need(from <= to, 'from must be before to')
    need(daysBetween(from, to) < 92, 'a recap covers at most 92 days')
  } else {
    const n = days === undefined || days === null || days === '' ? 1 : Number(days)
    need(Number.isInteger(n) && n >= 1 && n <= 92, 'days must be a whole number from 1 to 92')
    to = today
    from = addDays(today, -(n - 1))
  }
  const n = daysBetween(from, to) + 1
  const label = to === today
    ? (n === 1 ? "Today's recap" : n === 2 ? 'Last 2 days recap' : n === 7 ? 'Last week recap' : `Last ${n} days recap`)
    : (n === 1 ? `Recap of ${dayName(to)} ${dm(to)}` : `${n} days recap`)
  return {
    from, to, days: n,
    since: new Date(localMidnightISO(from)).toISOString(),
    until: new Date(localMidnightISO(addDays(to, 1))).toISOString(),
    label, range: rangeText(from, to),
  }
}

const SHORT = { wattstone: 'WS', betonga: 'BG', beide: 'WS+BG' }

/**
 * The recap as data.
 * opts: { company?, days?, from?, to?, since_last?, intro?, next?: string[], task_ids? }
 */
export function buildRecap(opts = {}, now = new Date()) {
  const company = opts.company && opts.company !== 'all' ? normalizeCompany(opts.company) : ''
  need(!company || COMPANIES[company], `company must be one of ${Object.keys(COMPANIES).join(', ')} or all`)
  const p = recapPeriod(opts, company, now)
  const lo = Date.parse(p.since)
  const hi = Date.parse(p.until)
  const inP = (iso) => { const t = at(iso); return t >= lo && t < hi }

  let tasks = listTasks({ company: company || undefined, withComments: true })
  if (Array.isArray(opts.task_ids) && opts.task_ids.length) tasks = tasks.filter((t) => opts.task_ids.includes(t.id))

  const card = (t) => ({
    id: t.id, title: t.title, company: t.company, company_short: SHORT[t.company] ?? '',
    topic: t.topic_label, topic_color: t.topic_color, status: t.status,
    progress: t.progress, due_date: t.due_date, due_in_days: t.due_in_days, overdue: t.overdue,
    next_step: t.progress.next_step, last_note: t.last_note,
  })

  const done = []
  for (const t of tasks) {
    const steps = t.subtasks.filter((s) => s.status === 'done' && inP(s.done_at))
    const comments = (t.comments ?? []).filter((c) => inP(c.created_at))
    const isNew = inP(t.created_at)
    const finished = t.status === 'done' && inP(t.done_at)
    if (!steps.length && !comments.length && !isNew && !finished) continue
    done.push({
      ...card(t),
      steps: steps.map((s) => s.title),
      comments: comments.slice(-1).map((c) => ({ author: c.author, body: c.body.length > 220 ? c.body.slice(0, 217) + '…' : c.body })),
      comment_count: comments.length, new: isNew, finished,
    })
  }
  // Most work first; finished projects on top
  done.sort((a, b) => (b.finished - a.finished) || (b.steps.length - a.steps.length) || (b.new - a.new))

  const active = tasks.filter((t) => t.status !== 'done')
  const touched = new Set(done.map((d) => d.id))
  // Next steps: projects worked on first, then those due soonest
  const upNext = active
    .filter((t) => t.progress.next_step)
    .sort((a, b) => (touched.has(b.id) - touched.has(a.id)) || ((a.due_in_days ?? 1e9) - (b.due_in_days ?? 1e9)))
    .slice(0, 8)
    .map(card)
  const running = active.filter((t) => t.status === 'in_progress' || t.status === 'blocked')
    .sort((a, b) => b.progress.percent - a.progress.percent)
    .map(card)
  const notStarted = active.filter((t) => t.status === 'open').map(card)

  const next = (Array.isArray(opts.next) ? opts.next : String(opts.next ?? '').split('\n'))
    .map((s) => String(s).replace(/^[-•*\s]+/, '').trim()).filter(Boolean).slice(0, 10)

  return {
    title: "What's going on",
    company, company_name: company ? COMPANIES[company].label : 'Wattstone & Betonga',
    period: p,
    intro: String(opts.intro ?? '').trim().slice(0, 3000),
    next,
    stats: {
      steps_done: done.reduce((n, d) => n + d.steps.length, 0),
      projects_done: done.filter((d) => d.finished).length,
      projects_new: done.filter((d) => d.new).length,
      running: running.length,
      comments: done.reduce((n, d) => n + d.comment_count, 0),
    },
    done,
    up_next: upNext,
    running,
    not_started: notStarted,
    attention: active.filter((t) => t.status === 'blocked' || t.overdue).map(card),
    upcoming: active.filter((t) => !t.overdue && t.due_in_days !== null && t.due_in_days <= 14)
      .sort((a, b) => a.due_in_days - b.due_in_days).map(card),
    link: `${config.publicUrl}/${config.viewToken ? `view/${config.viewToken}/` : ''}`,
  }
}

export const recapSubject = (r) => {
  const s = r.stats
  const what = [
    s.steps_done && `${s.steps_done} step${s.steps_done === 1 ? '' : 's'} done`,
    s.projects_done && `${s.projects_done} project${s.projects_done === 1 ? '' : 's'} finished`,
    s.projects_new && `${s.projects_new} new`,
  ].filter(Boolean).join(', ')
  return `What's going on – ${r.period.label.replace(/ recap$/, '').replace(/^Today's$/, 'today')} (${r.period.range.replace(/ \d{4}$/, '')})${what ? `: ${what}` : ''}`
}

// ─── E-mail ──────────────────────────────────────────────────────────────────

// Colours from the doodle: warm paper, dark-brown ink, coffee
const C = {
  bg: '#ffffff', card: '#ffffff', ink: '#2a2320', muted: '#6b625b', line: '#e9e4de', accent: '#d08a68',
  soft: '#f3ece6', good: '#2f8f4e', bad: '#c8453b', bar: '#e9e4de',
}
const FONT = "Nunito,'Segoe UI',-apple-system,Roboto,Helvetica,Arial,sans-serif"
const CHIP = {
  WS: ['#ffe24d', '#1b1b1b'], BG: ['#0d1f3c', '#45d9fd'], 'WS+BG': ['#e9e4de', '#2a2320'],
}
const chip = (short) => {
  if (!short) return ''
  const [bg, fg] = CHIP[short] ?? CHIP['WS+BG']
  return `<span style="display:inline-block;background:${bg};color:${fg};font-size:10px;font-weight:800;letter-spacing:.04em;border-radius:999px;padding:2px 7px;vertical-align:2px">${esc(short)}</span>`
}
const tag = (text, bg, fg) => `<span style="display:inline-block;background:${bg};color:${fg};font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;border-radius:999px;padding:2px 7px;vertical-align:2px">${esc(text)}</span>`

/** A progress bar as a table (Outlook ignores widths on divs) */
function bar(percent, width = 120) {
  const p = Math.max(0, Math.min(100, Math.round(percent)))
  const fill = p === 100 ? C.good : C.ink
  return `<table role="presentation" cellspacing="0" cellpadding="0" width="${width}" style="width:${width}px;border-collapse:separate;display:inline-table;vertical-align:middle"><tr>
    ${p ? `<td width="${p}%" style="background:${fill};height:6px;line-height:6px;font-size:0;border-radius:${p === 100 ? 3 : '3px 0 0 3px'}">&nbsp;</td>` : ''}
    ${p < 100 ? `<td style="background:${C.bar};height:6px;line-height:6px;font-size:0;border-radius:${p ? '0 3px 3px 0' : 3}">&nbsp;</td>` : ''}
  </tr></table>`
}
const progressText = (t) => (t.progress.total ? `${t.progress.done}/${t.progress.total}` : `${t.progress.percent} %`)
function dueText(t) {
  if (!t.due_date) return ''
  if (t.overdue) return `<span style="color:${C.bad};font-weight:700">overdue since ${esc(dmy(t.due_date))}</span>`
  if (t.due_in_days === 0) return '<b>due today</b>'
  if (t.due_in_days === 1) return '<b>due tomorrow</b>'
  return `due ${esc(dmy(t.due_date))}${t.due_in_days <= 14 ? ` (in ${t.due_in_days} days)` : ''}`
}

const h2 = (icon, text, sub = '') => `<tr><td style="padding:30px 0 10px">
  <div style="font-size:19px;font-weight:800;color:${C.ink};letter-spacing:-.01em">${icon}&nbsp; ${esc(text)}${sub ? ` <span style="font-size:13px;font-weight:600;color:${C.muted}">${sub}</span>` : ''}</div>
  <div style="width:46px;height:3px;background:${C.accent};border-radius:3px;margin-top:6px;font-size:0;line-height:3px">&nbsp;</div>
</td></tr>`

function stat(value, label) {
  return `<td width="25%" style="padding:4px;vertical-align:top"><div style="background:${C.card};border:1.5px solid ${C.ink};border-radius:14px 18px 12px 16px;padding:12px 10px;text-align:center">
    <div style="font-size:26px;font-weight:800;color:${C.ink};line-height:1.1">${esc(value)}</div>
    <div style="font-size:11px;font-weight:700;color:${C.muted};text-transform:uppercase;letter-spacing:.05em;margin-top:4px">${esc(label)}</div></div></td>`
}

function doneCard(t) {
  const flags = [t.finished && tag('Finished', C.good, '#fff'), t.new && tag('New', C.accent, '#fff')].filter(Boolean).join(' ')
  const MAX = 8
  const more = t.steps.length > MAX ? `<tr><td></td><td style="padding:3px 0;font-size:13px;color:${C.muted}">+ ${t.steps.length - MAX} more</td></tr>` : ''
  const steps = t.steps.slice(0, MAX).map((s) => `<tr><td width="22" style="vertical-align:top;padding:3px 0;color:${C.good};font-weight:800;font-size:15px">✓</td>
    <td style="padding:3px 0;font-size:14px;line-height:1.45;color:${C.ink}">${esc(s)}</td></tr>`).join('') + more
  const comments = t.comments.map((c) => `<div style="margin-top:8px;padding:8px 10px;background:${C.soft};border-radius:10px;font-size:13px;line-height:1.45;color:${C.ink}">
    <b>${esc(c.author || 'Note')}:</b> ${esc(c.body)}</div>`).join('')
  const plain = !t.steps.length && !t.comments.length
  return `<tr><td style="padding:0 0 10px"><div style="background:${C.card};border:1px solid ${C.line};border-radius:14px;padding:14px 16px">
    <div style="font-size:15px;font-weight:800;color:${C.ink};line-height:1.35">${esc(t.title)} ${chip(t.company_short)} ${flags}</div>
    <div style="margin-top:6px;font-size:12px;color:${C.muted}">${bar(t.progress.percent)} &nbsp;${progressText(t)} steps${t.due_date ? ` · ${dueText(t)}` : ''}</div>
    ${steps ? `<table role="presentation" cellspacing="0" cellpadding="0" width="100%" style="margin-top:8px">${steps}</table>` : ''}
    ${comments}
    ${plain && t.new ? `<div style="margin-top:8px;font-size:13px;color:${C.muted}">New project${t.progress.total ? ` with ${t.progress.total} steps` : ''}${t.next_step ? ` – starts with: ${esc(t.next_step)}` : ''}</div>` : ''}
  </div></td></tr>`
}

function nextRow(t) {
  return `<tr><td width="22" style="vertical-align:top;padding:7px 0;color:${C.accent};font-weight:800;font-size:15px">→</td>
    <td style="padding:7px 0;border-bottom:1px solid ${C.line};font-size:14px;line-height:1.45;color:${C.ink}">${esc(t.next_step)}
    <div style="font-size:12px;color:${C.muted};margin-top:1px">${esc(t.title)} ${chip(t.company_short)}${t.due_date ? ` · ${dueText(t)}` : ''}</div></td></tr>`
}

function runningRow(t) {
  return `<tr>
    <td style="padding:8px 8px 8px 0;border-bottom:1px solid ${C.line};font-size:14px;color:${C.ink};line-height:1.35">${esc(t.title)} ${chip(t.company_short)}
      ${t.status === 'blocked' ? ` ${tag('Blocked', C.bad, '#fff')}` : ''}${t.due_date ? `<div style="font-size:12px;color:${C.muted};margin-top:1px">${dueText(t)}</div>` : ''}</td>
    <td width="130" style="padding:8px 0;border-bottom:1px solid ${C.line};white-space:nowrap;text-align:right">${bar(t.progress.percent, 80)}
      <span style="font-size:12px;color:${C.muted};display:inline-block;width:42px;text-align:right">${progressText(t)}</span></td></tr>`
}

/** doodleSrc: 'cid:…' when sent (embedded), a URL for the browser preview */
export function renderRecapHtml(r, { doodleSrc } = {}) {
  doodleSrc ??= `${config.publicUrl}/recap-doodle.gif`
  // A new doodle gets a new address, so browsers don't show a cached old one
  if (!doodleSrc.startsWith('cid:')) doodleSrc += `?v=${DOODLE_VERSION}`
  const rows = []
  if (r.intro) rows.push(`<tr><td style="padding:18px 0 0;font-size:15px;line-height:1.6;color:${C.ink};white-space:pre-wrap">${esc(r.intro)}</td></tr>`)

  const s = r.stats
  rows.push(`<tr><td style="padding:18px 0 0"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 -4px"><tr>
    ${stat(s.steps_done, s.steps_done === 1 ? 'Step done' : 'Steps done')}${stat(s.projects_done, 'Finished')}${stat(s.projects_new, 'New projects')}${stat(s.running, 'Running')}
  </tr></table></td></tr>`)

  if (r.attention.length) {
    rows.push(`<tr><td style="padding:18px 0 0"><div style="border:1.5px solid ${C.bad};border-radius:14px;padding:12px 16px">
      <div style="font-size:12px;font-weight:800;color:${C.bad};text-transform:uppercase;letter-spacing:.05em">Needs attention</div>
      ${r.attention.map((t) => `<div style="font-size:14px;margin-top:7px;color:${C.ink}"><b>${esc(t.title)}</b> ${chip(t.company_short)} –
        ${t.status === 'blocked' ? `<span style="color:${C.bad}">blocked${t.last_note ? ': ' + esc(t.last_note) : ''}</span>` : ''}${t.status === 'blocked' && t.overdue ? ' · ' : ''}${t.overdue ? dueText(t) : ''}</div>`).join('')}
    </div></td></tr>`)
  }

  rows.push(h2('✅', 'Done', r.done.length ? `in ${r.done.length} project${r.done.length === 1 ? '' : 's'}` : ''))
  rows.push(r.done.length ? r.done.map(doneCard).join('')
    : `<tr><td style="font-size:14px;color:${C.muted};padding:0 0 6px">No steps ticked off in this period.</td></tr>`)

  if (r.next.length || r.up_next.length) {
    rows.push(h2('👉', "What's next"))
    const own = r.next.map((n) => `<tr><td width="22" style="vertical-align:top;padding:7px 0;color:${C.accent};font-weight:800;font-size:15px">→</td>
      <td style="padding:7px 0;border-bottom:1px solid ${C.line};font-size:14px;line-height:1.45;color:${C.ink};font-weight:700">${esc(n)}</td></tr>`).join('')
    rows.push(`<tr><td><table role="presentation" width="100%" cellspacing="0" cellpadding="0">${own}${r.up_next.slice(0, r.next.length ? 5 : 8).map(nextRow).join('')}</table></td></tr>`)
  }

  if (r.running.length) {
    rows.push(h2('⏳', 'Running', `${r.running.length} project${r.running.length === 1 ? '' : 's'}`))
    rows.push(`<tr><td><table role="presentation" width="100%" cellspacing="0" cellpadding="0">${r.running.map(runningRow).join('')}</table>
      ${r.not_started.length ? `<div style="font-size:13px;color:${C.muted};margin-top:10px">Not started yet: ${r.not_started.map((t) => esc(t.title)).join(' · ')}</div>` : ''}</td></tr>`)
  }

  if (r.upcoming.length) {
    rows.push(h2('📅', 'Coming up', 'next 14 days'))
    rows.push(`<tr><td>${r.upcoming.map((t) => `<div style="font-size:14px;padding:5px 0;color:${C.ink}">${esc(t.title)} ${chip(t.company_short)} – ${dueText(t)}</div>`).join('')}</td></tr>`)
  }

  rows.push(`<tr><td style="padding:28px 0 6px" align="center">
    <a href="${esc(r.link)}" style="display:inline-block;background:${C.ink};color:#fff;text-decoration:none;font-weight:800;font-size:15px;padding:12px 22px;border-radius:14px 18px 12px 16px">See all projects →</a>
  </td></tr>`)

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(recapSubject(r))}</title></head>
<body style="margin:0;padding:0;background:${C.bg};font-family:${FONT};color:${C.ink};-webkit-text-size-adjust:100%">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${C.bg}"><tr><td align="center" style="padding:16px 12px 28px">
<table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;font-family:${FONT}">
  <tr><td style="padding:6px 0 0"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
    <td style="vertical-align:middle;padding-right:12px">
      <div style="font-size:12px;font-weight:800;color:${C.accent};text-transform:uppercase;letter-spacing:.08em">${esc(r.company_name)} · ${esc(r.period.label)}</div>
      <div style="font-size:30px;font-weight:800;color:${C.ink};letter-spacing:-.02em;line-height:1.15;margin-top:4px">What's going on</div>
      <div style="font-size:14px;color:${C.muted};margin-top:4px">${esc(r.period.range)}</div>
    </td>
    <td width="200" style="width:200px;vertical-align:middle" align="right"><img src="${esc(doodleSrc)}" width="200" alt="A doodle of a girl typing on her laptop with headphones on, a coffee and her dog next to her" style="display:block;width:200px;max-width:200px;height:auto;border:0"></td>
  </tr></table></td></tr>
  ${rows.join('\n')}
  <tr><td style="padding:16px 0 0;font-size:12px;color:${C.muted};text-align:center;line-height:1.5">Sent from the projects workspace · ${esc(dmy(localDate()))}</td></tr>
</table></td></tr></table></body></html>`
}

export function renderRecapText(r) {
  const out = [`WHAT'S GOING ON – ${r.company_name}`, `${r.period.label} · ${r.period.range}`, '']
  if (r.intro) out.push(r.intro, '')
  const s = r.stats
  out.push(`${s.steps_done} steps done · ${s.projects_done} finished · ${s.projects_new} new projects · ${s.running} running`, '')
  if (r.attention.length) {
    out.push('NEEDS ATTENTION')
    for (const t of r.attention) out.push(`  ! ${t.title}${t.status === 'blocked' ? ' – blocked' : ''}${t.overdue ? ` – overdue since ${dmy(t.due_date)}` : ''}`)
    out.push('')
  }
  out.push('DONE')
  if (!r.done.length) out.push('  No steps ticked off in this period.')
  for (const t of r.done) {
    out.push(`  ${t.title} [${t.company_short}] – ${progressText(t)} steps${t.finished ? ' – FINISHED' : ''}${t.new ? ' – NEW' : ''}`)
    for (const st of t.steps) out.push(`    ✓ ${st}`)
    for (const c of t.comments) out.push(`    ${c.author || 'Note'}: ${c.body}`)
  }
  if (r.next.length || r.up_next.length) {
    out.push('', "WHAT'S NEXT")
    for (const n of r.next) out.push(`  → ${n}`)
    for (const t of r.up_next.slice(0, r.next.length ? 5 : 8)) out.push(`  → ${t.next_step} (${t.title})`)
  }
  if (r.running.length) {
    out.push('', 'RUNNING')
    for (const t of r.running) out.push(`  ${t.title} – ${progressText(t)} (${t.progress.percent} %)${t.status === 'blocked' ? ' – blocked' : ''}${t.due_date ? ` – due ${dmy(t.due_date)}` : ''}`)
  }
  if (r.upcoming.length) {
    out.push('', 'COMING UP')
    for (const t of r.upcoming) out.push(`  ${t.title} – due ${dmy(t.due_date)}`)
  }
  out.push('', `All projects: ${r.link}`)
  return out.join('\n')
}

let doodle
const DOODLE_VERSION = createHash('sha1').update(readFileSync(new URL('./web/recap-doodle.gif', import.meta.url))).digest('hex').slice(0, 8)
const doodleAttachment = () => ({
  filename: 'whats-going-on.gif', cid: 'doodle@recap',
  content: (doodle ??= readFileSync(new URL('./web/recap-doodle.gif', import.meta.url))),
})

/** Build and e-mail the recap. to: addresses (default: whoever got the last one, else RECAP_TO) */
export async function sendRecap({ to, ...opts } = {}) {
  const list = (Array.isArray(to) ? to : String(to ?? '').split(/[,;\s]+/)).map((e) => String(e).trim()).filter(Boolean)
  const recipients = list.length ? list : recapRecipients()
  need(recipients.length, 'Who should get the recap? Pass "to" (e-mail addresses)')
  need(recipients.every(emailOk), 'to must be e-mail addresses')
  const r = buildRecap(opts)
  const subject = recapSubject(r)
  const info = await sendMail({
    to: recipients, subject, text: renderRecapText(r),
    html: renderRecapHtml(r, { doodleSrc: 'cid:doodle@recap' }), attachments: [doodleAttachment()],
  })
  getDb().prepare('INSERT INTO recaps (company, since, until, recipients, subject, data) VALUES (?, ?, ?, ?, ?, ?)')
    .run(r.company, r.period.since, r.period.until, recipients.join(', '), subject, JSON.stringify(r))
  return { recipients, subject, period: r.period, stats: r.stats, messageId: info.messageId }
}
