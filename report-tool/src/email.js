/**
 * The weekly e-mail: HTML (table layout + inline styles so Outlook and Gmail
 * show it properly) plus a plain-text part, sent over SMTP.
 */
import nodemailer from 'nodemailer'
import { readFileSync } from 'node:fs'
import { config } from './config.js'
import { getDb } from './db.js'
import { buildReport } from './service.js'

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export function money(n, currency = config.currency) {
  if (n == null || Number.isNaN(n)) return '–'
  return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(n)
}
const num = (n, digits = 0) => (n == null ? '–' : new Intl.NumberFormat('de-DE', { maximumFractionDigits: digits }).format(n))
const pct = (n) => (n == null ? '' : `${n >= 0 ? '+' : ''}${num(n * 100, 0)} %`)

const SOURCE_LABEL = { api: 'live', claude: 'von Claude', manual: 'manuell', shopify: 'live' }
const STATUS_LABEL = { done: 'Erledigt', in_progress: 'In Arbeit', blocked: 'Blockiert', open: 'Offen' }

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

function changeCell(n, invert = false, dark = false) {
  if (n == null) return ''
  const good = invert ? n < 0 : n > 0
  const color = n === 0 ? (dark ? C.dim : C.muted) : good ? (dark ? C.accent : C.good) : (dark ? '#ff8a80' : C.bad)
  return `<div style="font-size:12px;color:${color};margin-top:4px;font-weight:600">${esc(pct(n))} <span style="font-weight:400;color:${dark ? C.dim : C.muted}">ggü. Vorwoche</span></div>`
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

/** logoSrc: 'cid:…' when sent (embedded), a URL for the browser preview */
export function renderHtml(r, { logoSrc } = {}) {
  C = { ...(THEMES[r.company] ?? THEMES.wattstone), ...STATUS_COLORS }
  FONT = C.font
  logoSrc ??= `${config.publicUrl}/${C.logo}`
  const c = r.currency
  const s = r.sales
  const parts = []

  parts.push(`<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 -4px"><tr>
    ${kpi('Umsatz Shop', s ? money(s.revenue, c) : 'keine Daten', changeCell(r.change.revenue, false, true), true)}
    ${kpi('Bestellungen', s ? num(s.orders) : '–', changeCell(r.change.orders))}
    ${kpi('Ausgaben', money(r.spend.total, c), changeCell(r.change.spend, true))}
    ${kpi('ROAS', r.kpis.roas == null ? '–' : `${num(r.kpis.roas, 2)}×`, `<div style="font-size:12px;color:${C.muted};margin-top:4px">Umsatz ÷ Werbekosten</div>`)}
  </tr></table>`)

  parts.push(h2('Verkäufe über den Shop'))
  if (s) {
    parts.push(`<table width="100%" cellspacing="0" cellpadding="0">
      <tr>${td('Bestellungen')}${td(`<b>${num(s.orders)}</b>`, true)}</tr>
      <tr>${td(`Umsatz ${small('brutto inkl. Versand, abzgl. Erstattungen')}`)}${td(`<b>${money(s.revenue, c)}</b>`, true)}</tr>
      <tr>${td('Ø Bestellwert')}${td(money(s.aov, c), true)}</tr>
      <tr>${td('davon über den Zaun-Konfigurator')}${td(`${num(s.configuratorOrders)} Best. · ${money(s.configuratorRevenue, c)}`, true)}</tr>
      <tr>${td('Werbekosten je Bestellung')}${td(money(r.kpis.cost_per_order, c), true)}</tr>
    </table>`)
  } else {
    parts.push(`<p style="color:${C.muted}">Keine Verkaufsdaten – Shopify ist noch nicht verbunden.</p>`)
  }

  parts.push(h2('Ausgaben'))
  const rows = r.spend.channels.map((ch) => `<tr>${td(`${esc(ch.name)} ${small(`(${SOURCE_LABEL[ch.source] ?? ch.source})`)}`)}
    ${td(num(ch.clicks), true)}${td(num(ch.conversions, 1), true)}${td(money(ch.spend, c), true)}</tr>`)
  for (const cost of r.spend.costs) {
    rows.push(`<tr>${td(`${esc(cost.category)}${cost.note ? ' ' + small(esc(cost.note)) : ''}`)}${td('')}${td('')}${td(money(cost.amount, c), true)}</tr>`)
  }
  if (rows.length) {
    parts.push(`<table width="100%" cellspacing="0" cellpadding="0">
      <tr>${th('Posten')}${th('Klicks', 1)}${th('Conv.', 1)}${th('Kosten', 1)}</tr>${rows.join('')}
      <tr><td colspan="3" style="font-size:14px;font-weight:800;padding:10px 8px;background:${C.ink};color:#fff;border-radius:10px 0 0 10px">Summe</td>
          <td style="text-align:right;font-size:14px;font-weight:800;padding:10px 8px;background:${C.ink};color:${C.accent};border-radius:0 10px 10px 0">${money(r.spend.total, c)}</td></tr>
    </table>`)
    const top = r.spend.channels.flatMap((ch) => (ch.topCampaigns ?? []).map((k) => ({ ...k, ch: ch.name })))
    if (top.length) {
      parts.push(`<p style="font-size:11px;text-transform:uppercase;letter-spacing:.06em;font-weight:700;color:${C.muted};margin:18px 0 4px">Top-Kampagnen</p>
        <table width="100%" cellspacing="0" cellpadding="0">${top.map((k) =>
          `<tr>${td(`${esc(k.name)} ${small(esc(k.ch))}`)}${td(num(k.conversions, 1) + ' Conv.', true)}${td(money(Number(k.spend), c), true)}</tr>`).join('')}</table>`)
    }
  } else {
    parts.push(`<p style="color:${C.muted}">Für diese Woche wurden noch keine Ausgaben erfasst.</p>`)
  }

  const metrics = Object.entries(r.metrics ?? {})
  if (metrics.length) {
    parts.push(h2('Weitere Kennzahlen'))
    parts.push(`<table width="100%" cellspacing="0" cellpadding="0">${metrics.map(([k, v]) =>
      `<tr>${td(esc(k))}${td(`<b>${esc(typeof v === 'number' ? num(v, 2) : v)}</b>`, true)}</tr>`).join('')}</table>`)
  }

  parts.push(h2('Projekte & Aufgaben'))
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
    const doneNow = t.steps_done_this_week ?? []
    const tc = t.topic_color || '#8a8a85'
    return `<div style="border:1px solid ${C.line};border-left:5px solid ${tc};border-radius:12px;padding:12px 14px;margin:0 0 8px">
      <div style="font-size:14px">${companyPill(t)}<b>${esc(t.title)}</b>${t.owner ? ` ${small('– ' + esc(t.owner))}` : ''}</div>
      ${t.topic_label ? `<div style="font-size:12px;color:${C.muted};margin-top:2px"><span style="display:inline-block;width:9px;height:9px;border-radius:3px;background:${tc};margin-right:6px"></span>${esc(t.topic_label)}${t.due_date ? ' · fällig ' + esc(t.due_date.split('-').reverse().join('.')) : ''}</div>` : ''}
      ${p.total ? `${bar(p.percent, tc)}<div style="font-size:12px;color:${C.muted}"><b style="color:${C.ink}">${p.percent} %</b> · ${p.done}/${p.total} Schritte${p.next_step && t.status !== 'done' ? ` · als Nächstes: ${esc(p.next_step)}` : ''}</div>` : ''}
      ${doneNow.length ? `<div style="font-size:12px;margin-top:6px">✓ diese Woche: ${doneNow.map(esc).join(', ')}</div>` : ''}
      ${t.status === 'blocked' && t.last_note ? `<div style="font-size:12px;color:${C.bad};margin-top:4px">Blockiert: ${esc(t.last_note)}</div>` : ''}
    </div>`
  }
  const group = (title, list) => !list.length ? '' : `<p style="font-size:13px;font-weight:800;margin:14px 0 6px">${esc(title)}${pill(list.length)}</p>${list.map(card).join('')}`
  const taskHtml = [
    group('Diese Woche abgeschlossen', r.tasks.done),
    group('In Arbeit', r.tasks.in_progress),
    group('Blockiert', r.tasks.blocked),
    group('Geplant', r.tasks.open),
  ].join('')
  if (r.tasks.steps_done) parts.push(`<p style="font-size:13px;color:${C.muted};margin:0 0 4px">${r.tasks.steps_done} Arbeitsschritte diese Woche erledigt.</p>`)
  parts.push(taskHtml || `<p style="color:${C.muted}">Keine Aufgaben erfasst.</p>`)

  if (r.updates.length) {
    parts.push(h2('Updates & Berichte'))
    for (const u of r.updates) {
      parts.push(`<div style="margin:10px 0;padding:12px 14px;background:${C.bg};border-radius:10px;border-left:4px solid #c9c9c3">
        <div style="font-size:14px;font-weight:800">${esc(u.title)}</div>
        ${u.body ? `<div style="font-size:13px;color:#333;white-space:pre-wrap;margin-top:4px">${esc(u.body)}</div>` : ''}
      </div>`)
    }
  }

  if (r.errors.length) {
    parts.push(`<p style="font-size:12px;color:${C.bad};margin-top:24px">Hinweis: ${r.errors.map(esc).join(' · ')}</p>`)
  }

  const link = `${config.publicUrl}/?week=${r.week.start}#${r.company}-bericht`
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>${esc(subject(r))}</title></head>
<body style="margin:0;background:${C.bg};font-family:${FONT};color:${C.text}">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="640" cellspacing="0" cellpadding="0" style="max-width:640px;background:#fff;border-radius:14px;overflow:hidden">
<tr><td style="background:${C.ink};padding:22px 28px">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
    <td><img src="${esc(logoSrc)}" alt="${esc(r.company_name)}" height="${C.logoHeight}" style="height:${C.logoHeight}px;display:block;border:0"></td>
    <td align="right"><span style="display:inline-block;background:${C.badge};color:${C.onBadge};font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;border-radius:999px;padding:4px 10px">Wochenbericht</span></td>
  </tr></table>
  <h1 style="font-family:${C.head};font-size:30px;font-weight:800;margin:20px 0 2px;color:#fff;letter-spacing:-.02em">${esc(r.week.label.split(' / ')[0])} <span style="color:${C.accent}">/ ${esc(r.week.label.split(' / ')[1] ?? '')}</span></h1>
  <div style="font-size:14px;color:${C.dim}">${esc(r.company_name)} · ${esc(r.week.range)}</div>
</td></tr>
<tr><td style="padding:22px 28px 8px">
  ${parts.join('\n')}
</td></tr>
<tr><td style="padding:16px 28px 28px">
  <a href="${esc(link)}" style="display:inline-block;background:${C.button};color:${C.onButton};font-weight:800;font-size:14px;text-decoration:none;border-radius:${C.radius}px;padding:12px 20px">Live-Ansicht öffnen →</a>
</td></tr>
<tr><td style="background:${C.ink};color:${C.dim};font-size:11px;padding:12px 28px">${esc(r.company_name)}${r.site ? ' · ' + esc(r.site) : ''} · automatisch erstellt am ${esc(new Date(r.generated_at).toLocaleDateString('de-DE'))}</td></tr>
</table></td></tr></table></body></html>`
}

export function renderText(r) {
  const c = r.currency
  const s = r.sales
  const lines = [
    `${r.company_name} – Wochenbericht ${r.week.label} (${r.week.range})`, '',
    `Umsatz Shop:      ${s ? money(s.revenue, c) : 'keine Daten'} ${pct(r.change.revenue)}`,
    `Bestellungen:     ${s ? num(s.orders) : '–'} ${pct(r.change.orders)}`,
    s ? `  davon Konfigurator: ${num(s.configuratorOrders)} (${money(s.configuratorRevenue, c)})` : null,
    `Ausgaben gesamt:  ${money(r.spend.total, c)} ${pct(r.change.spend)}`,
    `ROAS:             ${r.kpis.roas == null ? '–' : num(r.kpis.roas, 2) + 'x'}`,
    '', 'Ausgaben:',
    ...r.spend.channels.map((ch) => `  ${ch.name}: ${money(ch.spend, c)} (${num(ch.clicks)} Klicks, ${num(ch.conversions, 1)} Conv.)`),
    ...r.spend.costs.map((x) => `  ${x.category}: ${money(x.amount, c)}${x.note ? ' – ' + x.note : ''}`),
  ]
  const metrics = Object.entries(r.metrics ?? {})
  if (metrics.length) lines.push('', 'Weitere Kennzahlen:', ...metrics.map(([k, v]) => `  ${k}: ${v}`))
  lines.push('', 'Projekte & Aufgaben:')
  for (const [key, label] of Object.entries(STATUS_LABEL)) {
    for (const t of r.tasks[key]) {
      const p = t.progress
      lines.push(`  [${label}]${t.company_label ? ' ' + t.company_label + ':' : ''} ${t.title}${p?.total ? ` – ${p.percent} % (${p.done}/${p.total})` : ''}`)
      if (t.steps_done_this_week?.length) lines.push(`      ✓ ${t.steps_done_this_week.join(', ')}`)
    }
  }
  if (r.updates.length) lines.push('', 'Updates:', ...r.updates.map((u) => `  • ${u.title}${u.body ? '\n    ' + u.body.replace(/\n/g, '\n    ') : ''}`))
  lines.push('', `Live-Ansicht: ${config.publicUrl}/?week=${r.week.start}#${r.company}-bericht`)
  return lines.filter((l) => l !== null).join('\n')
}

export const subject = (r) => `${r.company_name} Wochenbericht ${r.week.label}: ${r.sales ? money(r.sales.revenue, r.currency) + ' Umsatz, ' + r.sales.orders + ' Bestellungen' : 'Übersicht'}`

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

/**
 * Build and send the report for the week containing `week`.
 * kind 'scheduled' is recorded so the scheduler never sends a week twice.
 */
export async function sendReport({ company, week, to, kind = 'manual' } = {}) {
  const report = await buildReport(week, company) // checks company
  const rc = config.reports[report.company]
  const recipients = to?.length ? to : rc.recipients
  if (!recipients.length) throw new Error(`No recipients for ${rc.name}: set ${report.company.toUpperCase()}_REPORT_RECIPIENTS or pass "to"`)
  const info = await getTransport().sendMail({
    from: config.smtp.from,
    to: recipients,
    cc: to?.length || !rc.cc.length ? undefined : rc.cc,
    subject: subject(report),
    text: renderText(report),
    html: renderHtml(report, { logoSrc: 'cid:logo@report' }),
    attachments: [{ filename: 'logo.png', cid: 'logo@report', content: readFileSync(new URL(`./web/${emailLogo(report.company)}`, import.meta.url)) }],
  })
  getDb().prepare('INSERT INTO reports (company, week_start, kind, recipients, data) VALUES (?, ?, ?, ?, ?)')
    .run(report.company, report.week.start, kind, recipients.join(', '), JSON.stringify(report))
  return { company: report.company, week: report.week, recipients, messageId: info.messageId }
}
