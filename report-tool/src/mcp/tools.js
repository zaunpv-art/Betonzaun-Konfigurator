/**
 * The tools Claude gets when it is connected to the report tool.
 *
 * `backend` has the same functions as service.js: in the server it *is*
 * service.js, in the stdio bridge (stdio.js) it forwards to the HTTP API of a
 * deployed instance.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { channelLabel } from '../channels.js'

const STATUS = z.enum(['open', 'in_progress', 'blocked', 'done'])
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD')

const ok = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] })
const wrap = (fn) => async (args) => {
  try {
    return ok(await fn(args))
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: e.message }] }
  }
}

export function createMcpServer(backend) {
  const server = new McpServer(
    { name: 'betonzaun-report', version: '1.0.0' },
    {
      instructions:
        'Report tool of the company intranet. Use it to keep the task list current (create tasks, ' +
        'set status open / in_progress / blocked / done with a short note on what changed) and to file ' +
        'reports, e.g. the weekly ads performance, so they appear in the weekly e-mail to the boss. ' +
        'Dates are YYYY-MM-DD. Money is in EUR unless stated. Write notes in German.',
    },
  )

  server.registerTool('list_tasks', {
    title: 'Aufgaben anzeigen',
    description: 'List tasks with their status. Filter by status or owner. Use before updating, to find the task id.',
    inputSchema: { status: STATUS.optional(), owner: z.string().optional(), include_done: z.boolean().optional() },
    annotations: { readOnlyHint: true },
  }, wrap(({ status, owner, include_done }) => backend.listTasks({ status, owner, includeDone: include_done ?? false })))

  server.registerTool('create_task', {
    title: 'Aufgabe anlegen',
    description: 'Create a task on the task list (e.g. something the user starts working on).',
    inputSchema: {
      title: z.string().min(1), description: z.string().optional(), status: STATUS.optional(),
      owner: z.string().optional().describe('Who works on it'), due_date: DATE.optional(), note: z.string().optional(),
    },
  }, wrap((args) => backend.createTask(args, 'claude')))

  server.registerTool('update_task', {
    title: 'Aufgabe aktualisieren',
    description: 'Change a task: status and/or a progress note (what was done, what is next, what blocks it). ' +
      'Every call is logged in the task history and the latest note shows in the weekly report.',
    inputSchema: {
      id: z.number().int(), status: STATUS.optional(), note: z.string().optional(),
      title: z.string().optional(), description: z.string().optional(), owner: z.string().optional(),
      due_date: DATE.nullable().optional(),
    },
  }, wrap(({ id, ...rest }) => backend.updateTask(id, rest, 'claude')))

  server.registerTool('post_ads_performance', {
    title: 'Ads-Performance melden',
    description: 'File the ad performance of one channel for one week (e.g. from a Google Ads or Meta report). ' +
      'The spend counts towards "Ausgaben" in the weekly report for that channel unless the channel is ' +
      'connected live by API. Posting again for the same channel and week replaces the earlier figures.',
    inputSchema: {
      channel: z.string().describe('google_ads, meta_ads, microsoft_ads or another channel name'),
      period_start: DATE.describe('First day of the period (Monday of the week)'),
      period_end: DATE.optional(),
      spend: z.number().describe('Cost in EUR'),
      clicks: z.number().optional(), impressions: z.number().optional(),
      conversions: z.number().optional(), conversion_value: z.number().optional(),
      top_campaigns: z.array(z.object({
        name: z.string(), spend: z.number(), clicks: z.number().optional(), conversions: z.number().optional(),
      })).optional(),
      summary: z.string().optional().describe('Short German summary: what went well, what not, next steps'),
      metrics: z.record(z.string(), z.union([z.number(), z.string()])).optional()
        .describe('Further figures for the report, e.g. {"CTR": "4,1 %", "CPC": 1.23}'),
    },
  }, wrap(({ channel, period_start, period_end, summary, metrics, ...figures }) => backend.addUpdate({
    kind: 'ads_performance', channel, period_start, period_end,
    title: `Ads-Performance ${channelLabel(channel)}`, body: summary ?? '',
    data: { ...figures, ...(metrics ? { metrics } : {}) },
  }, 'claude')))

  server.registerTool('post_update', {
    title: 'Update / Notiz melden',
    description: 'File a note or report for the weekly report (status update, finding, sales figures, leads …). ' +
      'kind "sales" with data {revenue, orders} is used as shop sales when Shopify is not connected. ' +
      'data.metrics {"Name": value} adds rows to "Weitere Kennzahlen".',
    inputSchema: {
      title: z.string().min(1), body: z.string().optional(),
      kind: z.string().optional().describe('note (default), sales, leads, seo, …'),
      period_start: DATE.optional().describe('Week it belongs to; default: today'),
      period_end: DATE.optional(),
      data: z.record(z.string(), z.any()).optional(),
    },
  }, wrap((args) => backend.addUpdate(args, 'claude')))

  server.registerTool('add_cost', {
    title: 'Kosten erfassen',
    description: 'Record a spend that no connected channel covers (agency, other ad network, tools, print …).',
    inputSchema: { date: DATE, category: z.string().min(1), amount: z.number(), note: z.string().optional() },
  }, wrap((args) => backend.addCost(args, 'claude')))

  server.registerTool('get_weekly_report', {
    title: 'Wochenbericht abrufen',
    description: 'The weekly report as data: sales, spend per channel, ROAS, tasks, updates. ' +
      'week = any date in the week; default: last complete week.',
    inputSchema: { week: DATE.optional() },
    annotations: { readOnlyHint: true },
  }, wrap(({ week }) => backend.buildReport(week)))

  server.registerTool('send_weekly_report', {
    title: 'Wochenbericht senden',
    description: 'E-mail the weekly report now. Only when the user asks for it. Without "to" it goes to the configured recipients (the boss).',
    inputSchema: { week: DATE.optional(), to: z.array(z.string().email()).optional() },
    annotations: { destructiveHint: false, openWorldHint: true },
  }, wrap(({ week, to }) => backend.sendReport({ week, to })))

  return server
}
