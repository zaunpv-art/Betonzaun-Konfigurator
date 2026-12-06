/**
 * The weekly e-mail: HTML (table layout + inline styles so Outlook and Gmail
 * show it properly) plus a plain-text part, sent over SMTP.
 */
import nodemailer from 'nodemailer'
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

function changeCell(n, invert = false) {
  if (n == null) return ''
  const good = invert ? n < 0 : n > 0
  const color = n === 0 ? '#6b7280' : good ? '#15803d' : '#b91c1c'
  return `<div style="font-size:12px;color:${color};margin-top:2px">${esc(pct(n))} ggü. Vorwoche</div>`
}

function kpi(label, value, sub = '') {
  return `<td style="padding:12px;border:1px solid #e5e7eb;border-radius:6px;vertical-align:top;width:25%">
    <div style="font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:.04em">${esc(label)}</div>
    <div style="font-size:22px;font-weight:700;color:#111827;margin-top:4px">${esc(value)}</div>${sub}</td>`
}

const h2 = (t) => `<h2 style="font-size:16px;color:#111827;margin:28px 0 8px;border-bottom:2px solid #111827;padding-bottom:4px">${esc(t)}</h2>`
const th = (t, right) => `<th style="text-align:${right ? 'right' : 'left'};font-size:12px;color:#6b7280;padding:6px 8px;border-bottom:1px solid #e5e7eb">${esc(t)}</th>`
const td = (t, right) => `<td style="text-align:${right ? 'right' : 'left'};font-size:14px;padding:6px 8px;border-bottom:1px solid #f3f4f6">${t}</td>`

export function renderHtml(r) {
  const c = r.currency
  const s = r.sales
  const parts = []

  parts.push(`<table role="presentation" width="100%" cellspacing="8" cellpadding="0"><tr>
    ${kpi('Umsatz Shop', s ? money(s.revenue, c) : 'keine Daten', changeCell(r.change.revenue))}
    ${kpi('Bestellungen', s ? num(s.orders) : '–', changeCell(r.change.orders))}
    ${kpi('Ausgaben gesamt', money(r.spend.total, c), changeCell(r.change.spend, true))}
    ${kpi('ROAS', r.kpis.roas == null ? '–' : `${num(r.kpis.roas, 2)}×`, '<div style="font-size:12px;color:#6b7280;margin-top:2px">Umsatz ÷ Werbekosten</div>')}
  </tr></table>`)

  // Sales
  parts.push(h2('Verkäufe über den Shop'))
  if (s) {
    parts.push(`<table width="100%" cellspacing="0" cellpadding="0">
      <tr>${td('Bestellungen')}${td(num(s.orders), true)}</tr>
      <tr>${td('Umsatz (brutto inkl. Versand, abzgl. Erstattungen)')}${td(money(s.revenue, c), true)}</tr>
      <tr>${td('Ø Bestellwert')}${td(money(s.aov, c), true)}</tr>
      <tr>${td('davon über den Zaun-Konfigurator')}${td(`${num(s.configuratorOrders)} Best. · ${money(s.configuratorRevenue, c)}`, true)}</tr>
      <tr>${td('Werbekosten je Bestellung')}${td(money(r.kpis.cost_per_order, c), true)}</tr>
    </table>`)
  } else {
    parts.push('<p style="color:#6b7280">Keine Verkaufsdaten – Shopify ist noch nicht verbunden.</p>')
  }

  // Spend
  parts.push(h2('Ausgaben'))
  const rows = r.spend.channels.map((ch) => `<tr>${td(`${esc(ch.name)} <span style="color:#9ca3af;font-size:12px">(${SOURCE_LABEL[ch.source] ?? ch.source})</span>`)}
    ${td(num(ch.clicks), true)}${td(num(ch.conversions, 1), true)}${td(money(ch.spend, c), true)}</tr>`)
  for (const cost of r.spend.costs) {
    rows.push(`<tr>${td(`${esc(cost.category)}${cost.note ? ` <span style="color:#9ca3af;font-size:12px">${esc(cost.note)}</span>` : ''}`)}${td('')}${td('')}${td(money(cost.amount, c), true)}</tr>`)
  }
  if (rows.length) {
    parts.push(`<table width="100%" cellspacing="0" cellpadding="0">
      <tr>${th('Posten')}${th('Klicks', 1)}${th('Conversions', 1)}${th('Kosten', 1)}</tr>${rows.join('')}
      <tr><td colspan="3" style="font-size:14px;font-weight:700;padding:8px">Summe</td>
          <td style="text-align:right;font-size:14px;font-weight:700;padding:8px">${money(r.spend.total, c)}</td></tr>
    </table>`)
    const top = r.spend.channels.flatMap((ch) => (ch.topCampaigns ?? []).map((k) => ({ ...k, ch: ch.name })))
    if (top.length) {
      parts.push(`<p style="font-size:12px;color:#6b7280;margin:12px 0 4px">Top-Kampagnen</p>
        <table width="100%" cellspacing="0" cellpadding="0">${top.map((k) =>
          `<tr>${td(`${esc(k.name)} <span style="color:#9ca3af;font-size:12px">${esc(k.ch)}</span>`)}${td(num(k.conversions, 1) + ' Conv.', true)}${td(money(Number(k.spend), c), true)}</tr>`).join('')}</table>`)
    }
  } else {
    parts.push('<p style="color:#6b7280">Für diese Woche wurden noch keine Ausgaben erfasst.</p>')
  }

  // Further figures
  const metrics = Object.entries(r.metrics ?? {})
  if (metrics.length) {
    parts.push(h2('Weitere Kennzahlen'))
    parts.push(`<table width="100%" cellspacing="0" cellpadding="0">${metrics.map(([k, v]) =>
      `<tr>${td(esc(k))}${td(esc(typeof v === 'number' ? num(v, 2) : v), true)}</tr>`).join('')}</table>`)
  }

  // Tasks
  parts.push(h2('Aufgaben'))
  const taskList = (title, list) => !list.length ? '' : `<p style="font-size:13px;font-weight:700;margin:12px 0 4px">${esc(title)} (${list.length})</p>
    <ul style="margin:0;padding-left:20px">${list.map((t) => `<li style="font-size:14px;margin:3px 0">${esc(t.title)}${t.owner ? ` <span style="color:#6b7280">– ${esc(t.owner)}</span>` : ''}${t.last_note ? `<br><span style="font-size:12px;color:#6b7280">${esc(t.last_note)}</span>` : ''}</li>`).join('')}</ul>`
  const taskHtml = [
    taskList('Diese Woche erledigt', r.tasks.done),
    taskList('In Arbeit', r.tasks.in_progress),
    taskList('Blockiert', r.tasks.blocked),
    taskList('Offen', r.tasks.open),
  ].join('')
  parts.push(taskHtml || '<p style="color:#6b7280">Keine Aufgaben erfasst.</p>')

  // Updates
  if (r.updates.length) {
    parts.push(h2('Updates & Berichte'))
    for (const u of r.updates) {
      parts.push(`<div style="margin:10px 0;padding:10px 12px;background:#f9fafb;border-left:3px solid #9ca3af">
        <div style="font-size:14px;font-weight:700">${esc(u.title)}</div>
        ${u.body ? `<div style="font-size:13px;color:#374151;white-space:pre-wrap;margin-top:4px">${esc(u.body)}</div>` : ''}
      </div>`)
    }
  }

  if (r.errors.length) {
    parts.push(`<p style="font-size:12px;color:#b91c1c;margin-top:24px">Hinweis: ${r.errors.map(esc).join(' · ')}</p>`)
  }

  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>${esc(subject(r))}</title></head>
<body style="margin:0;background:#f3f4f6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="640" cellspacing="0" cellpadding="0" style="max-width:640px;background:#fff;border-radius:8px">
<tr><td style="padding:24px 28px">
  <div style="font-size:12px;color:#6b7280">${esc(r.company)} · Wochenbericht</div>
  <h1 style="font-size:22px;margin:4px 0 2px">${esc(r.week.label)}</h1>
  <div style="font-size:14px;color:#6b7280;margin-bottom:16px">${esc(r.week.range)}</div>
  ${parts.join('\n')}
  <p style="font-size:12px;color:#9ca3af;margin-top:28px">Live-Ansicht: <a href="${esc(config.publicUrl)}/?week=${esc(r.week.start)}" style="color:#6b7280">${esc(config.publicUrl)}</a></p>
</td></tr></table></td></tr></table></body></html>`
}

export function renderText(r) {
  const c = r.currency
  const s = r.sales
  const lines = [
    `${r.company} – Wochenbericht ${r.week.label} (${r.week.range})`, '',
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
  lines.push('', 'Aufgaben:')
  for (const [key, label] of Object.entries(STATUS_LABEL)) {
    for (const t of r.tasks[key]) lines.push(`  [${label}] ${t.title}${t.owner ? ' – ' + t.owner : ''}`)
  }
  if (r.updates.length) lines.push('', 'Updates:', ...r.updates.map((u) => `  • ${u.title}${u.body ? '\n    ' + u.body.replace(/\n/g, '\n    ') : ''}`))
  lines.push('', `Live-Ansicht: ${config.publicUrl}/?week=${r.week.start}`)
  return lines.filter((l) => l !== null).join('\n')
}

export const subject = (r) => `${r.company} Wochenbericht ${r.week.label}: ${r.sales ? money(r.sales.revenue, r.currency) + ' Umsatz, ' + r.sales.orders + ' Bestellungen' : 'Übersicht'}`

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
export async function sendReport({ week, to, kind = 'manual' } = {}) {
  const recipients = to?.length ? to : config.recipients
  if (!recipients.length) throw new Error('No recipients: set REPORT_RECIPIENTS or pass "to"')
  const report = await buildReport(week)
  const info = await getTransport().sendMail({
    from: config.smtp.from,
    to: recipients,
    cc: to?.length ? undefined : config.cc,
    subject: subject(report),
    text: renderText(report),
    html: renderHtml(report),
  })
  getDb().prepare('INSERT INTO reports (week_start, kind, recipients, data) VALUES (?, ?, ?, ?)')
    .run(report.week.start, kind, recipients.join(', '), JSON.stringify(report))
  return { week: report.week, recipients, messageId: info.messageId }
}
