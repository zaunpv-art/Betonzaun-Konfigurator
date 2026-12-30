/**
 * The report e-mail (weekly, monthly or for any period) and the reminder the day before:
 * HTML (table layout + inline styles so Outlook and Gmail show it properly) plus a
 * plain-text part, sent over SMTP.
 */
import nodemailer from 'nodemailer'
import { readFileSync } from 'node:fs'
import { config } from './config.js'
import { getDb } from './db.js'
import { buildReport } from './service.js'
import { getSettings } from './settings.js'

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export function money(n, currency = config.currency) {
  if (n == null || Number.isNaN(n)) return '–'
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(n)
}
const num = (n, digits = 0) => (n == null ? '–' : new Intl.NumberFormat('en-GB', { maximumFractionDigits: digits }).format(n))
const pct = (n) => (n == null ? '' : `${n >= 0 ? '+' : ''}${num(n * 100, 0)} %`)

const SOURCE_LABEL = { api: 'live', claude: 'from Claude', manual: 'manual', shopify: 'live' }
const STATUS_LABEL = { done: 'Done', in_progress: 'In progress', blocked: 'Blocked', open: 'Planned' }

/**
 * Each company's e-mail looks like its website:
 * wattstone – wattstone.de: near-black, signal yellow, warm off-white, Inter
 * betonga   – betonzaun.de: navy, magenta button, cyan on navy, DM Sans / Ubuntu
 * ink = dark surfaces and text, accent = colour on dark surfaces,
 * button/onButton = call to action. Topic colours are the same in both.
 */
const THEMES = {
  wattstone: {
    ink: '#1b1b1b', text: '#1b1b1b', accent: '#ffe24d', button: '#ffe24d', onButton: '#1b1b1b', badge: '#ffe24d', onBadge: '#1b1b1b',
    bg: '#f4f4f1', line: '#ebebe8', muted: '#62625e', dim: '#bdbdb8', radius: 10,
    font: "Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif", head: "Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
    logo: 'logo-light.png', logoHeight: 28,
  },
  betonga: {
    ink: '#0d1f3c', text: '#0d1f3c', accent: '#45d9fd', button: '#e91e8c', onButton: '#ffffff', badge: '#e91e8c', onBadge: '#ffffff',
    bg: '#f5f7fb', line: '#e2e7ef', muted: '#5a6880', dim: '#aab6c8', radius: 999,
    font: "'DM Sans',-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif", head: "Ubuntu,'DM Sans',-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
    logo: 'logo-betonga-light.png', logoHeight: 26,
  },
}
export const emailLogo = (company) => (THEMES[company] ?? THEMES.wattstone).logo
const STATUS_COLORS = { good: '#279a4b', bad: '#d64242' }
// Set per render (rendering is synchronous)
let C = { ...THEMES.wattstone, ...STATUS_COLORS }
let FONT = C.font
let PREV = 'previous week'

function changeCell(n, invert = false, dark = false) {
  if (n == null) return ''
  const good = invert ? n < 0 : n > 0
  const color = n === 0 ? (dark ? C.dim : C.muted) : good ? (dark ? C.accent : C.good) : (dark ? '#ff8a80' : C.bad)
  return `<div style="font-size:12px;color:${color};margin-top:4px;font-weight:600">${esc(pct(n))} <span style="font-weight:400;color:${dark ? C.dim : C.muted}">vs. ${esc(PREV)}</span></div>`
}

function kpi(label, value, sub = '', dark = false) {
  const bg = dark ? C.ink : '#ffffff'
  return `<td style="padding:4px;width:25%;vertical-align:top"><div style="background:${bg};border:1px solid ${dark ? C.ink : C.line};border-radius:12px;padding:14px">
    <div style="font-size:11px;color:${dark ? C.dim : C.muted};text-transform:uppercase;letter-spacing:.06em;font-weight:600">${esc(label)}</div>
    <div style="font-size:21px;font-weight:800;color:${dark ? C.accent : C.ink};margin-top:4px;letter-spacing:-.01em">${esc(value)}</div>${sub}</div></td>`
}

const h2 = (t) => `<h2 style="font-family:${C.head};font-size:17px;font-weight:800;color:${C.ink};margin:30px 0 10px;letter-spacing:-.01em">
  <span style="border-bottom:3px solid ${C.ink};padding:0 1px 2px">${esc(t)}</span></h2>`
const th = (t, right) => `<th style="text-align:${right ? 'right' : 'left'};font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:${C.muted};padding:6px 8px;border-bottom:1px solid ${C.line}">${esc(t)}</th>`
const td = (t, right) => `<td style="text-align:${right ? 'right' : 'left'};font-size:14px;padding:7px 8px;border-bottom:1px solid ${C.line}">${t}</td>`
const pill = (t) => `<span style="display:inline-block;background:${C.ink};color:#fff;font-size:11px;font-weight:700;border-radius:999px;padding:1px 8px;margin-left:4px">${esc(t)}</span>`
const small = (t) => `<span style="color:${C.muted};font-size:12px">${t}</span>`

/** The boss opens the read-only link when there is one (no login needed) */
const liveLink = (r) => `${config.publicUrl}/${config.viewToken ? `view/${config.viewToken}/` : ''}${r.period?.kind === 'week' || !r.period ? `?week=${r.week.start}` : ''}#${r.company}-bericht`
const dmy = (d) => d.split('-').reverse().join('/')
/** "due 15/02/2027", red "overdue by 3 days" */
function dueText(t) {
  if (!t.due_date) return ''
  if (t.overdue) return `<b style="color:${C.bad}">overdue by ${-t.due_in_days} day${t.due_in_days === -1 ? '' : 's'}</b> (due ${esc(dmy(t.due_date))})`
  return `due ${esc(dmy(t.due_date))}`
}
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '')
function resultHtml(t) {
  const url = safeUrl(t.link)
  if (!t.result && !url) return ''
  return `<div style="font-size:13px;margin-top:8px;padding:8px 10px;background:${C.bg};border-radius:8px">
    <b>Result:</b> ${esc(t.result)}${url ? ` <a href="${esc(url)}" style="color:${C.ink};font-weight:700">Open →</a>` : ''}</div>`
}

const TASK_ONLY = (r) => !(r.sections ?? []).some((s) => ['kpis', 'sales', 'spend', 'metrics'].includes(s))
/** 'weekly report', 'monthly report', 'task report' or 'report' */
export function reportName(r) {
  const k = r.period?.kind ?? 'week'
  if (k === 'week') return TASK_ONLY(r) ? 'weekly task report' : 'weekly report'
  if (k === 'month') return TASK_ONLY(r) ? 'monthly task report' : 'monthly report'
  return TASK_ONLY(r) ? 'task report' : 'report'
}
const prevName = (r) => ({ week: 'previous week', month: 'previous month' })[r.period?.kind ?? 'week'] ?? 'previous period'
const thisName = (r) => ({ week: 'this week', month: 'this month' })[r.period?.kind ?? 'week'] ?? 'in this period'
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1)
const has = (r, id) => !r.sections || r.sections.includes(id)

/** Shown above the report in the reminder e-mail */
export function reminderBanner({ sendAt, recipients, missing, link }) {
  return `<div style="margin:0 0 18px;padding:16px 18px;border-radius:12px;background:${C.bg};border:1.5px solid ${C.ink}">
    <div style="font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;color:${C.muted}">Reminder</div>
    <div style="font-size:15px;margin-top:6px">This report goes out <b>${esc(sendAt)}</b> to <b>${esc(recipients.join(', '))}</b>.
      Below is how it looks right now.</div>
    ${missing.length ? `<div style="font-size:14px;margin-top:10px"><b>Still missing:</b><ul style="margin:6px 0 0;padding-left:20px">${missing.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>`
      : `<div style="font-size:14px;margin-top:10px;color:${C.good}"><b>Nothing missing</b> – it's ready.</div>`}
    <div style="font-size:13px;color:${C.muted};margin-top:10px">To change it, tell Claude (e.g. <i>“add three highlights to the ${esc(recipients.length ? 'report' : 'report')}”</i> or <i>“only include ads and projects”</i>) or open the workspace. Nothing to do? It goes out by itself.</div>
    <a href="${esc(link)}" style="display:inline-block;margin-top:12px;background:${C.button};color:${C.onButton};font-weight:800;font-size:13px;text-decoration:none;border-radius:${C.radius}px;padding:9px 16px">Open the report →</a>
  </div>`
}

/** What the person should still add before the report goes out */
export function missingItems(r) {
  const out = []
  if (has(r, 'highlights') && !r.highlights?.length) out.push('Highlights – ask Claude to write 3 short points, or leave the section out')
  if (has(r, 'sales') && !r.sales) out.push('Shop sales for this period')
  if (has(r, 'spend') && !r.spend.channels.length && !r.spend.costs.length) out.push('Ad spend – no Google / Meta numbers or costs entered')
  const silent = (r.tasks.attention ?? []).filter((t) => !t.comment_count_in_period)
  if (has(r, 'attention') && silent.length) out.push(`A comment on ${silent.length === 1 ? 'the blocked/overdue project' : `${silent.length} blocked/overdue projects`}: ${silent.map((t) => t.title).slice(0, 4).join(', ')}`)
  for (const e of r.errors ?? []) out.push(`Data source problem: ${e}`)
  return out
}

/** logoSrc: 'cid:…' when sent (embedded), a URL for the browser preview; banner: HTML (or a function returning it) shown first */
export function renderHtml(r, { logoSrc, banner = '' } = {}) {
  const b = reportBlocks(r, { logoSrc })
  return shell(subject(r), b.logoSrc, r, [{ ...b, banner }], b.link)
}

/** Several reports of one company in one e-mail, one after the other (e.g. last week, then this week) */
export function renderCombinedHtml(reports, { logoSrc } = {}) {
  const blocks = reports.map((r) => reportBlocks(r, { logoSrc }))
  const last = reports.at(-1)
  return shell(combinedSubject(reports), blocks[0].logoSrc, last, blocks, blocks.at(-1).link)
}

export const combinedSubject = (reports) => {
  const r = reports[0]
  const labels = reports.map((x) => (x.period?.label ?? x.week.label).replace(/ \/ \d{4}$/, ''))
  const year = (reports.at(-1).period?.label ?? '').match(/\/ (\d{4})$/)?.[1]
  return `${r.company_name} ${reportName(r)} ${labels.join(' + ')}${year ? ' / ' + year : ''}`
}

function reportBlocks(r, { logoSrc } = {}) {
  C = { ...(THEMES[r.company] ?? THEMES.wattstone), ...STATUS_COLORS }
  FONT = C.font
  PREV = prevName(r)
  logoSrc ??= `${config.publicUrl}/${C.logo}`
  const c = r.currency
  const s = r.sales
  const parts = []

  if (r.intro) parts.push(`<p style="font-size:15px;line-height:1.55;margin:0 0 14px;white-space:pre-wrap">${esc(r.intro)}</p>`)

  if (has(r, 'highlights') && r.highlights?.length) {
    parts.push(`<div style="margin:0 0 16px;padding:14px 16px;border-radius:12px;background:${C.ink}">
      <div style="font-size:12px;font-weight:800;color:${C.accent};text-transform:uppercase;letter-spacing:.06em">Highlights</div>
      ${r.highlights.map((h) => `<div style="font-size:15px;color:#fff;margin-top:8px;line-height:1.45"><span style="color:${C.accent};font-weight:800">●</span>&nbsp; ${esc(h)}</div>`).join('')}
    </div>`)
  }

  if (has(r, 'kpis')) {
    parts.push(`<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 -4px"><tr>
      ${kpi('Shop revenue', s ? money(s.revenue, c) : 'no data', changeCell(r.change.revenue, false, true), true)}
      ${kpi('Orders', s ? num(s.orders) : '–', changeCell(r.change.orders))}
      ${kpi('Spend', money(r.spend.total, c), changeCell(r.change.spend, true))}
      ${kpi('ROAS', r.kpis.roas == null ? '–' : `${num(r.kpis.roas, 2)}×`, r.change.roas != null ? changeCell(r.change.roas) : `<div style="font-size:12px;color:${C.muted};margin-top:4px">Revenue ÷ ad spend</div>`)}
    </tr></table>`)
  }

  const attention = r.tasks.attention ?? []
  if (has(r, 'attention') && attention.length) {
    parts.push(`<div style="margin:18px 0 0;padding:14px 16px;border:1.5px solid ${C.bad};border-radius:12px">
      <div style="font-size:13px;font-weight:800;color:${C.bad};text-transform:uppercase;letter-spacing:.05em">Needs attention</div>
      ${attention.map((t) => `<div style="font-size:14px;margin-top:8px"><b>${esc(t.title)}</b> –
        ${t.status === 'blocked' ? `<span style="color:${C.bad}">blocked${t.last_note ? ': ' + esc(t.last_note) : ''}</span>` : ''}
        ${t.status === 'blocked' && t.overdue ? ' · ' : ''}${t.overdue ? dueText(t) : ''}</div>`).join('')}
    </div>`)
  }

  if (has(r, 'sales')) {
    parts.push(h2('Shop sales'))
    if (s) {
      parts.push(`<table width="100%" cellspacing="0" cellpadding="0">
        <tr>${td('Orders')}${td(`<b>${num(s.orders)}</b>`, true)}</tr>
        <tr>${td(`Revenue ${small('gross incl. shipping, less refunds')}`)}${td(`<b>${money(s.revenue, c)}</b>`, true)}</tr>
        <tr>${td('Average order value')}${td(money(s.aov, c), true)}</tr>
        <tr>${td('of which via the configurator')}${td(`${num(s.configuratorOrders)} orders · ${money(s.configuratorRevenue, c)}`, true)}</tr>
        <tr>${td('Ad spend per order')}${td(money(r.kpis.cost_per_order, c), true)}</tr>
        ${r.previous?.revenue != null ? `<tr>${td(small(esc(cap(PREV))))}${td(small(`${num(r.previous.orders)} orders · ${money(r.previous.revenue, c)}`), true)}</tr>` : ''}
      </table>`)
    } else {
      parts.push(`<p style="color:${C.muted}">No sales data – Shopify is not connected yet.</p>`)
    }
  }

  if (has(r, 'spend')) {
    parts.push(h2('Spend'))
    const arrow = (n) => (n == null ? '' : ` <span style="font-size:11px;color:${n > 0 ? C.bad : n < 0 ? C.good : C.muted}">${n > 0 ? '▲' : n < 0 ? '▼' : ''}${esc(pct(n))}</span>`)
    const sub = (t, right) => `<td style="text-align:${right ? 'right' : 'left'};font-size:13px;color:${C.muted};padding:4px 8px 4px ${right ? 8 : 22}px;border-bottom:1px solid ${C.line}">${t}</td>`
    const valueOf = (v) => (v ? money(Number(v), c) : '–')
    const rows = r.spend.channels.flatMap((ch) => [
      `<tr>${td(`<b>${esc(ch.name)}</b> ${small(`(${SOURCE_LABEL[ch.source] ?? ch.source})`)}`)}
      ${td(`<b>${num(ch.clicks)}</b>`, true)}${td(`<b>${num(ch.conversions, 1)}</b>`, true)}${td(`<b>${valueOf(ch.conversionValue)}</b>`, true)}${td(`<b>${money(ch.spend, c)}</b>${arrow(ch.change)}`, true)}</tr>`,
      ...(ch.topCampaigns ?? []).map((k) => `<tr>${sub(esc(k.name))}${sub(k.clicks ? num(k.clicks) : '–', true)}${sub(num(k.conversions ?? 0, 1), true)}${sub(valueOf(k.conversionValue), true)}${sub(money(Number(k.spend), c), true)}</tr>`),
    ])
    for (const cost of r.spend.costs) {
      rows.push(`<tr>${td(`${esc(cost.category)}${cost.note ? ' ' + small(esc(cost.note)) : ''}`)}${td('')}${td('')}${td('')}${td(money(cost.amount, c), true)}</tr>`)
    }
    const convValue = r.spend.channels.reduce((n, ch) => n + (ch.conversionValue ?? 0), 0)
    if (rows.length) {
      parts.push(`<table width="100%" cellspacing="0" cellpadding="0">
        <tr>${th('Channel / campaign')}${th('Clicks', 1)}${th('Conv.', 1)}${th('Conv. value', 1)}${th('Cost', 1)}</tr>${rows.join('')}
        <tr><td colspan="3" style="font-size:14px;font-weight:800;padding:10px 8px;background:${C.ink};color:#fff;border-radius:10px 0 0 10px">Total</td>
            <td style="text-align:right;font-size:14px;font-weight:800;padding:10px 8px;background:${C.ink};color:#fff">${money(convValue, c)}</td>
            <td style="text-align:right;font-size:14px;font-weight:800;padding:10px 8px;background:${C.ink};color:${C.accent};border-radius:0 10px 10px 0">${money(r.spend.total, c)}</td></tr>
      </table>
      <p style="font-size:12px;color:${C.muted};margin:6px 0 0">Conv. value = what the conversions are worth as reported by Google / Meta (their own attribution; an order can be counted by both).</p>`)
    } else {
      parts.push(`<p style="color:${C.muted}">No spend recorded for ${esc(thisName(r).replace('in ', ''))} yet.</p>`)
    }
  }

  const metrics = Object.entries(r.metrics ?? {})
  if (has(r, 'metrics') && metrics.length) {
    parts.push(h2('Further metrics'))
    parts.push(`<table width="100%" cellspacing="0" cellpadding="0">${metrics.map(([k, v]) =>
      `<tr>${td(esc(k))}${td(`<b>${esc(typeof v === 'number' ? num(v, 2) : v)}</b>`, true)}</tr>`).join('')}</table>`)
  }

  if (has(r, 'projects')) {
    parts.push(h2('Projects & tasks'))
    const bar = (pctDone, color) => {
      const w = Math.max(0, Math.min(100, pctDone))
      return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:6px 0 2px"><tr>
        ${w > 0 ? `<td width="${w}%" style="background:${color};height:8px;border-radius:8px 0 0 8px;font-size:0;line-height:0${w === 100 ? ';border-radius:8px' : ''}">&nbsp;</td>` : ''}
        ${w < 100 ? `<td style="background:${C.line};height:8px;border-radius:${w > 0 ? '0 8px 8px 0' : '8px'};font-size:0;line-height:0">&nbsp;</td>` : ''}
      </tr></table>`
    }
    const companyPill = (t) => t.company_label
      ? `<span style="display:inline-block;background:${t.company === 'wattstone' ? '#1b1b1b' : t.company === 'beide' ? '#fff' : '#0d1f3c'};color:${t.company === 'wattstone' ? '#ffe24d' : t.company === 'beide' ? C.ink : '#fff'};${t.company === 'beide' ? `border:1.5px solid ${C.ink};` : ''}font-size:10px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;border-radius:999px;padding:1px 7px;margin-right:6px;vertical-align:2px">${esc(t.company_label)}</span>` : ''
    const card = (t) => {
      const p = t.progress
      const doneNow = t.steps_done_in_period ?? t.steps_done_this_week ?? []
      const tc = t.topic_color || '#8a8a85'
      return `<div style="border:1px solid ${C.line};border-left:5px solid ${tc};border-radius:12px;padding:12px 14px;margin:0 0 8px">
        <div style="font-size:14px">${companyPill(t)}<b>${esc(t.title)}</b>${t.owner ? ` ${small('– ' + esc(t.owner))}` : ''}</div>
        ${t.topic_label || t.due_date ? `<div style="font-size:12px;color:${C.muted};margin-top:2px">${t.topic_label ? `<span style="display:inline-block;width:9px;height:9px;border-radius:3px;background:${tc};margin-right:6px"></span>${esc(t.topic_label)}` : ''}${t.due_date ? `${t.topic_label ? ' · ' : ''}${dueText(t)}` : ''}</div>` : ''}
        ${p.total ? `${bar(p.percent, tc)}<div style="font-size:12px;color:${C.muted}"><b style="color:${C.ink}">${p.percent} %</b> · ${p.done}/${p.total} steps${p.next_step && t.status !== 'done' ? ` · next: ${esc(p.next_step)}` : ''}</div>` : ''}
        ${doneNow.length ? `<div style="font-size:12px;margin-top:6px">✓ ${esc(thisName(r))}: ${doneNow.map(esc).join(', ')}</div>` : ''}
        ${t.status === 'blocked' && t.last_note ? `<div style="font-size:12px;color:${C.bad};margin-top:4px">Blocked: ${esc(t.last_note)}</div>` : ''}
        ${(t.comments_in_period ?? []).slice(0, 2).map((cm) => `<div style="font-size:12px;color:${C.muted};margin-top:4px">💬 <b style="color:${C.ink}">${esc(cm.author || 'Someone')}</b>${cm.step ? ` on “${esc(cm.step)}”` : ''}: ${esc(cm.body.length > 160 ? cm.body.slice(0, 160) + '…' : cm.body)}</div>`).join('')}
        ${resultHtml(t)}
      </div>`
    }
    const group = (title, list) => !list.length ? '' : `<p style="font-size:13px;font-weight:800;margin:14px 0 6px">${esc(title)}${pill(list.length)}</p>${list.map(card).join('')}`
    const taskHtml = [
      group(`Completed ${thisName(r)}`, r.tasks.done),
      group('In progress', r.tasks.in_progress),
      group('Blocked', r.tasks.blocked),
      group('Planned', r.tasks.open),
    ].join('')
    const ch = (n) => (n == null ? '' : ` <span style="color:${n > 0 ? C.good : n < 0 ? C.bad : C.muted}">${n > 0 ? '▲' : n < 0 ? '▼' : ''} ${esc(pct(n))} vs. ${esc(PREV)}</span>`)
    const stats = [
      `<b style="color:${C.ink}">${r.tasks.steps_done}</b> steps completed${ch(r.change?.steps_done)}`,
      `<b style="color:${C.ink}">${r.tasks.done.length}</b> project${r.tasks.done.length === 1 ? '' : 's'} finished`,
      r.tasks.comments ? `<b style="color:${C.ink}">${r.tasks.comments}</b> comments` : '',
      r.tasks.created ? `<b style="color:${C.ink}">${r.tasks.created}</b> new` : '',
    ].filter(Boolean)
    parts.push(`<p style="font-size:13px;color:${C.muted};margin:0 0 4px">${cap(thisName(r))}: ${stats.join(' · ')}</p>`)
    parts.push(taskHtml || `<p style="color:${C.muted}">No tasks recorded.</p>`)
  }

  const upcoming = r.tasks.upcoming ?? []
  if (has(r, 'upcoming') && upcoming.length) {
    parts.push(`<p style="font-size:13px;font-weight:800;margin:18px 0 6px">Coming up (next 14 days)</p>
      <table width="100%" cellspacing="0" cellpadding="0">${upcoming.map((t) =>
        `<tr>${td(`${esc(t.title)} ${small(`${t.progress.percent} % done`)}`)}${td(t.due_in_days === 0 ? '<b>today</b>' : `${esc(dmy(t.due_date))} ${small(`in ${t.due_in_days} day${t.due_in_days === 1 ? '' : 's'}`)}`, true)}</tr>`).join('')}</table>`)
  }

  if (has(r, 'updates') && r.updates.length) {
    parts.push(h2('Updates & reports'))
    for (const u of r.updates) {
      parts.push(`<div style="margin:10px 0;padding:12px 14px;background:${C.bg};border-radius:10px;border-left:4px solid #c9c9c3">
        <div style="font-size:14px;font-weight:800">${esc(u.title)}</div>
        ${u.body ? `<div style="font-size:13px;color:#333;white-space:pre-wrap;margin-top:4px">${esc(u.body)}</div>` : ''}
      </div>`)
    }
  }

  if (r.errors.length) {
    parts.push(`<p style="font-size:12px;color:${C.bad};margin-top:24px">Note: ${r.errors.map(esc).join(' · ')}</p>`)
  }

  const link = liveLink(r)
  const kind = r.period?.kind ?? 'week'
  const [big, rest] = kind === 'week' ? [r.week.label.split(' / ')[0], `/ ${r.week.label.split(' / ')[1] ?? ''}`]
    : kind === 'month' ? [r.period.label.split(' ')[0], r.period.label.split(' ')[1]] : [r.period.label, '']
  const heading = `<h1 style="font-family:${C.head};font-size:${kind === 'custom' ? 24 : 30}px;font-weight:800;margin:20px 0 2px;color:#fff;letter-spacing:-.02em">${esc(big)} ${rest ? `<span style="color:${C.accent}">${esc(rest)}</span>` : ''}</h1>
  <div style="font-size:14px;color:${C.dim}">${esc(r.company_name)} · ${esc(r.period?.range ?? r.week.range)}</div>`
  return { heading, body: parts.join('\n'), link, logoSrc, theme: C, font: FONT }
}

/** The e-mail frame: logo bar, then each block (heading + body), the live-view button and the footer */
function shell(title, logoSrc, r, blocks, link) {
  C = blocks[0].theme
  const sections = blocks.map((b, i) => `${i ? `<tr><td style="background:${C.ink};padding:4px 28px 18px">${b.heading}</td></tr>` : ''}
<tr><td style="padding:22px 28px 8px">
  ${typeof b.banner === 'function' ? b.banner() : b.banner ?? ''}
  ${b.body}
</td></tr>`).join('\n')
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title></head>
<body style="margin:0;background:${C.bg};font-family:${blocks[0].font};color:${C.text}">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="640" cellspacing="0" cellpadding="0" style="max-width:640px;background:#fff;border-radius:14px;overflow:hidden">
<tr><td style="background:${C.ink};padding:22px 28px">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
    <td><img src="${esc(logoSrc)}" alt="${esc(r.company_name)}" height="${C.logoHeight}" style="height:${C.logoHeight}px;display:block;border:0"></td>
    <td align="right"><span style="display:inline-block;background:${C.badge};color:${C.onBadge};font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;border-radius:999px;padding:4px 10px">${esc(cap(reportName(r)))}</span></td>
  </tr></table>
  ${blocks[0].heading}
</td></tr>
${sections}
<tr><td style="padding:16px 28px 28px">
  <a href="${esc(link)}" style="display:inline-block;background:${C.button};color:${C.onButton};font-weight:800;font-size:14px;text-decoration:none;border-radius:${C.radius}px;padding:12px 20px">Open live view →</a>
</td></tr>
<tr><td style="background:${C.ink};color:${C.dim};font-size:11px;padding:12px 28px">${esc(r.company_name)}${r.site ? ' · ' + esc(r.site) : ''} · generated automatically on ${esc(new Date(r.generated_at).toLocaleDateString('en-GB'))}</td></tr>
</table></td></tr></table></body></html>`
}

export function renderText(r) {
  const c = r.currency
  const s = r.sales
  PREV = prevName(r)
  const lines = [`${r.company_name} – ${cap(reportName(r))} ${r.period?.label ?? r.week.label} (${r.period?.range ?? r.week.range})`, '']
  if (r.intro) lines.push(r.intro, '')
  if (has(r, 'highlights') && r.highlights?.length) lines.push('Highlights:', ...r.highlights.map((h) => `  • ${h}`), '')
  if (has(r, 'kpis')) {
    lines.push(
      `Shop revenue:     ${s ? money(s.revenue, c) : 'no data'} ${pct(r.change.revenue)}`,
      `Orders:           ${s ? num(s.orders) : '–'} ${pct(r.change.orders)}`,
      `Total spend:      ${money(r.spend.total, c)} ${pct(r.change.spend)}`,
      `ROAS:             ${r.kpis.roas == null ? '–' : num(r.kpis.roas, 2) + 'x'} ${pct(r.change.roas)}`,
      `(changes vs. ${PREV})`, '')
  }
  if (has(r, 'sales') && s) lines.push(`Sales: ${num(s.orders)} orders, ${money(s.revenue, c)} (via configurator: ${num(s.configuratorOrders)}, ${money(s.configuratorRevenue, c)})`, '')
  if (has(r, 'spend')) {
    lines.push('Spend:',
      ...r.spend.channels.flatMap((ch) => [`  ${ch.name}: ${money(ch.spend, c)} (${num(ch.clicks)} clicks, ${num(ch.conversions, 1)} Conv. worth ${money(ch.conversionValue ?? 0, c)}) ${pct(ch.change)}`,
        ...(ch.topCampaigns ?? []).map((k) => `    - ${k.name}: ${money(Number(k.spend), c)}, ${num(k.conversions ?? 0, 1)} Conv. worth ${money(Number(k.conversionValue ?? 0), c)}`)]),
      ...r.spend.costs.map((x) => `  ${x.category}: ${money(x.amount, c)}${x.note ? ' – ' + x.note : ''}`),
      `  Total: ${money(r.spend.total, c)}`, '')
  }
  const metrics = Object.entries(r.metrics ?? {})
  if (has(r, 'metrics') && metrics.length) lines.push('Further metrics:', ...metrics.map(([k, v]) => `  ${k}: ${v}`), '')
  if (has(r, 'attention') && r.tasks.attention?.length) {
    lines.push('NEEDS ATTENTION:', ...r.tasks.attention.map((t) =>
      `  ! ${t.title}${t.status === 'blocked' ? ' – blocked' + (t.last_note ? ': ' + t.last_note : '') : ''}${t.overdue ? ` – overdue by ${-t.due_in_days} day(s), due ${dmy(t.due_date)}` : ''}`), '')
  }
  if (has(r, 'projects')) {
    lines.push(`Projects & tasks (${r.tasks.steps_done} steps completed ${thisName(r)} ${pct(r.change?.steps_done)}):`)
    for (const [key, label] of Object.entries(STATUS_LABEL)) {
      for (const t of r.tasks[key]) {
        const p = t.progress
        lines.push(`  [${label}]${t.company_label ? ' ' + t.company_label + ':' : ''} ${t.title}${p?.total ? ` – ${p.percent} % (${p.done}/${p.total})` : ''}`)
        const doneNow = t.steps_done_in_period ?? t.steps_done_this_week ?? []
        if (doneNow.length) lines.push(`      ✓ ${doneNow.join(', ')}`)
        for (const cm of (t.comments_in_period ?? []).slice(0, 2)) lines.push(`      💬 ${cm.author || 'Someone'}: ${cm.body.slice(0, 160)}`)
        if (t.result || t.link) lines.push(`      Result: ${t.result}${t.link ? ' ' + t.link : ''}`)
      }
    }
    lines.push('')
  }
  if (has(r, 'upcoming') && r.tasks.upcoming?.length) lines.push('Coming up (next 14 days):', ...r.tasks.upcoming.map((t) => `  ${dmy(t.due_date)}  ${t.title} (${t.progress.percent} %)`), '')
  if (has(r, 'updates') && r.updates.length) lines.push('Updates:', ...r.updates.map((u) => `  • ${u.title}${u.body ? '\n    ' + u.body.replace(/\n/g, '\n    ') : ''}`), '')
  lines.push(`Live view: ${liveLink(r)}`)
  return lines.filter((l) => l !== null).join('\n')
}

export const subject = (r) => {
  const label = r.period?.label ?? r.week.label
  const figures = has(r, 'kpis') && r.sales ? `: ${money(r.sales.revenue, r.currency)} revenue, ${r.sales.orders} orders` : ''
  return `${r.company_name} ${reportName(r)} ${label}${figures}`
}

let transport
function getTransport() {
  if (!config.smtp.host) throw new Error('SMTP_HOST is not set – no e-mail can be sent')
  transport ??= nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
  })
  return transport
}
/** Send any e-mail from the configured sender */
export const sendMail = (msg) => getTransport().sendMail({ from: config.smtp.from, ...msg })

/** For tests: replace the SMTP transport */
export function setTransport(t) { transport = t }

const logoAttachment = (company) => ({ filename: 'logo.png', cid: 'logo@report', content: readFileSync(new URL(`./web/${emailLogo(company)}`, import.meta.url)) })

/** The report options from an API / Claude request */
export const reportOpts = (o = {}) => ({
  period: o.period, from: o.start ?? o.from, to: o.end ?? o.until,
  sections: o.sections, highlights: o.highlights, intro: o.intro, task_ids: o.task_ids, tasks_only: o.tasks_only,
})

/**
 * Build and send a report. week/date: any day in the week or month; period: week | month | custom
 * (custom needs start and end). to: other recipients (default: the company's settings).
 * kind 'scheduled' / 'scheduled_month' are recorded so the scheduler never sends twice.
 */
export async function sendReport({ company, week, date, dates, to, kind = 'manual', ...rest } = {}) {
  if (Array.isArray(dates) && dates.length > 1) return sendCombinedReport({ company, dates, to, kind, ...rest })
  const report = await buildReport(date ?? week, company, reportOpts(rest)) // checks company
  const settings = getSettings(report.company)
  const recipients = to?.length ? to : settings.recipients
  if (!recipients.length) throw new Error(`No recipients for ${report.company_name}: set them in the report settings or pass "to"`)
  const info = await getTransport().sendMail({
    from: config.smtp.from,
    to: recipients,
    cc: to?.length || !settings.cc.length ? undefined : settings.cc,
    subject: subject(report),
    text: renderText(report),
    html: renderHtml(report, { logoSrc: 'cid:logo@report' }),
    attachments: [logoAttachment(report.company)],
  })
  getDb().prepare('INSERT INTO reports (company, week_start, period_kind, period_end, kind, recipients, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(report.company, report.period.start, report.period.kind, report.period.end, kind, recipients.join(', '), JSON.stringify(report))
  return { company: report.company, week: report.period, period: report.period, recipients, messageId: info.messageId }
}

/** Build the reports for several periods (in the given order), e.g. last week and this week */
export const buildReports = (dates, company, opts) => Promise.all(dates.map((d) => buildReport(d, company, opts)))

/** Several periods in one e-mail, each with its own heading, one after the other */
async function sendCombinedReport({ company, dates, to, kind, ...rest }) {
  if (dates.length > 6) throw new Error('At most 6 periods in one e-mail')
  const reports = await buildReports(dates, company, reportOpts(rest))
  const first = reports[0]
  const settings = getSettings(first.company)
  const recipients = to?.length ? to : settings.recipients
  if (!recipients.length) throw new Error(`No recipients for ${first.company_name}: set them in the report settings or pass "to"`)
  const info = await getTransport().sendMail({
    from: config.smtp.from,
    to: recipients,
    cc: to?.length || !settings.cc.length ? undefined : settings.cc,
    subject: combinedSubject(reports),
    text: reports.map(renderText).join('\n\n' + '─'.repeat(40) + '\n\n'),
    html: renderCombinedHtml(reports, { logoSrc: 'cid:logo@report' }),
    attachments: [logoAttachment(first.company)],
  })
  const ins = getDb().prepare('INSERT INTO reports (company, week_start, period_kind, period_end, kind, recipients, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
  for (const r of reports) ins.run(r.company, r.period.start, r.period.kind, r.period.end, kind, recipients.join(', '), JSON.stringify(r))
  return { company: first.company, periods: reports.map((r) => r.period), period: first.period, recipients, messageId: info.messageId }
}

/** The reminder before a scheduled report: the report as it looks now, with what's missing on top */
export async function sendReminder({ company, period, date, to, sendAt }) {
  const report = await buildReport(date, company, { period })
  const settings = getSettings(report.company)
  const missing = missingItems(report)
  const link = `${config.publicUrl}/#${report.company}-bericht`
  const html = renderHtml(report, {
    logoSrc: 'cid:logo@report',
    banner: () => reminderBanner({ sendAt, recipients: settings.recipients, missing, link }),
  })
  const info = await getTransport().sendMail({
    from: config.smtp.from,
    to,
    subject: `Reminder: ${report.company_name} ${reportName(report)} goes out ${sendAt}${missing.length ? ` – ${missing.length} thing${missing.length === 1 ? '' : 's'} missing` : ''}`,
    text: [`This report goes out ${sendAt} to ${settings.recipients.join(', ')}.`, '',
      missing.length ? `Still missing:\n${missing.map((m) => `  - ${m}`).join('\n')}` : 'Nothing missing – it is ready.', '',
      `Change it: tell Claude, or open ${link}`, '', '────────', '', renderText(report)].join('\n'),
    html,
    attachments: [logoAttachment(report.company)],
  })
  return { company: report.company, period: report.period, to, missing, messageId: info.messageId }
}
