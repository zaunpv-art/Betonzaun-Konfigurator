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
import { COMPANIES, REPORT_COMPANIES, TOPICS, TEMPLATES } from '../catalog.js'
import { SECTIONS, SECTION_IDS } from '../settings.js'
import { OFFICE_STATUSES } from '../office.js'

/** Tool arguments → buildReport options */
const reportOpts = (o = {}) => ({
  period: o.period, from: o.start, to: o.end, sections: o.sections, highlights: o.highlights,
  intro: o.intro, task_ids: o.task_ids, tasks_only: o.tasks_only,
})

const STATUS = z.enum(['open', 'in_progress', 'blocked', 'done'])
const COMPANY = z.enum(Object.keys(COMPANIES))
const REPORT_COMPANY = z.enum(REPORT_COMPANIES)
  .describe('Whose figures: wattstone (Wattstone GmbH, wattstone.de) or betonga (Betonga GmbH, betonzaun.de)')
const TOPIC = z.string().describe(`One of: ${Object.entries(TOPICS).map(([id, t]) => `${id} (${t.label})`).join(', ')}`)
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
        'Report tool of the company intranet. The user works for two companies: Wattstone GmbH, wattstone.de (solar fences, ' +
        'wall and balcony PV) and Betonga GmbH, betonzaun.de (concrete and wood-concrete fences). Tasks are projects with an ' +
        'ordered list of steps; the progress bar is the share of steps done. When the user starts something ' +
        'new, create it with create_task and ALWAYS break it into the steps needed to reach the goal. ' +
        'While they work, tick steps off with update_subtask (status done, short note) and add comments. ' +
        'Also file reports, e.g. the weekly ads performance, so they appear in the weekly e-mail. Each company ' +
        'has its own reports and recipients (Wattstone GmbH → bm@wattstone.de, Betonga GmbH → bm@betonga.de), sent ' +
        'automatically on the schedule in get_report_settings with a reminder e-mail beforehand. When the user says what ' +
        'should be in the next report, save it with plan_report (highlights, sections, intro, projects). ' +
        'so figures, costs and updates always name the company; ask if it is unclear. ' +
        'For a quick progress update to the boss ("what\'s going on", "recap of the last 2 days") use get_recap / send_recap. ' +
        'The user also has an agent office (Office tab): AI workers with a role, and their task board. When the user names a worker ' +
        'or asks about the office or agents, call get_office first and work in that worker\'s role. ' +
        'Look up ids with list_tasks / get_task; never guess them. Dates are YYYY-MM-DD, money in EUR. ' +
        'Write titles, steps, notes and summaries in English (the user does not speak German); keep German product and brand names.',
    },
  )

  server.registerTool('list_tasks', {
    title: 'List tasks',
    description: 'List tasks (projects) with progress, next step and steps. Filter by company, topic, status or owner.',
    inputSchema: {
      company: COMPANY.optional(), topic: z.string().optional(), status: STATUS.optional(),
      owner: z.string().optional(), include_done: z.boolean().optional(),
    },
    annotations: { readOnlyHint: true },
  }, wrap(({ include_done, ...f }) => backend.listTasks({ ...f, includeDone: include_done ?? false })))

  server.registerTool('get_task', {
    title: 'Task details',
    description: 'One task with all steps (ids, status, notes), comments and history.',
    inputSchema: { id: z.number().int() },
    annotations: { readOnlyHint: true },
  }, wrap(({ id }) => backend.getTask(id)))

  server.registerTool('create_task', {
    title: 'Create task and break it into steps',
    description:
      'Create a task (project) and its steps. Break the goal into 5–14 concrete, checkable steps in the ' +
      'order they are done: clarify goal/scope and gather material first, then the work itself, then ' +
      'checks, review and approval by everyone involved, then publishing/upload/print and, where useful, ' +
      'evaluation. Make the steps specific to the company and task, not generic. Give a clear title, e.g. ' +
      '"Betonzaun Product Catalogue 2027". Typical sequences for reference:\n' +
      Object.values(TEMPLATES).map((t) => `- ${t.label}: ${t.steps.join(' → ')}`).join('\n'),
    inputSchema: {
      title: z.string().min(1),
      company: COMPANY.describe('wattstone (Wattstone GmbH), betonga (Betonga GmbH, betonzaun.de) or beide'),
      topic: TOPIC,
      description: z.string().optional().describe('Goal and scope in 1–3 sentences'),
      subtasks: z.array(z.object({
        title: z.string().min(1), note: z.string().optional(),
        status: STATUS.optional().describe('Only if the step is already started or done'),
      })).min(1),
      owner: z.string().optional(), due_date: DATE.optional(), status: STATUS.optional(),
      link: z.string().url().optional().describe('Where to see the work (brief, draft, live page …)'),
    },
  }, wrap((args) => backend.createTask(args, 'claude')))

  server.registerTool('update_task', {
    title: 'Change task',
    description: 'Change a task: title, description, company, topic, owner, due date, or status (e.g. blocked) with a note. ' +
      'Status follows the steps automatically (all steps done → done), so normally update steps instead. ' +
      'When a project is finished, set result (1–3 sentences: what was delivered, numbers if any – the boss reads it) ' +
      'and link (live page, PDF, ad preview …).',
    inputSchema: {
      id: z.number().int(), status: STATUS.optional(), note: z.string().optional(),
      title: z.string().optional(), description: z.string().optional(), owner: z.string().optional(),
      company: COMPANY.optional(), topic: z.string().optional(), due_date: DATE.nullable().optional(),
      result: z.string().optional().describe('Outcome for the boss, e.g. "Catalogue printed (2,000 copies), PDF online"'),
      link: z.string().optional().describe('http(s) link to the result; empty string removes it'),
    },
  }, wrap(({ id, ...rest }) => backend.updateTask(id, rest, 'claude')))

  server.registerTool('add_subtasks', {
    title: 'Add steps',
    description: 'Add steps to a task. position (0-based) inserts them before that step; default: at the end.',
    inputSchema: {
      task_id: z.number().int(),
      subtasks: z.array(z.object({ title: z.string().min(1), note: z.string().optional() })).min(1),
      position: z.number().int().min(0).optional(),
    },
  }, wrap(({ task_id, subtasks, position }) => backend.addSubtasks(task_id, subtasks, { position, source: 'claude' })))

  server.registerTool('update_subtask', {
    title: 'Update step',
    description: 'Tick off or change one step: status (open, in_progress, blocked, done), note, title, or move it ' +
      '(move: up/down, or position). Use the step id from get_task.',
    inputSchema: {
      id: z.number().int(), status: STATUS.optional(), note: z.string().optional(), title: z.string().optional(),
      move: z.enum(['up', 'down']).optional(), position: z.number().int().min(0).optional(),
    },
  }, wrap(({ id, ...rest }) => backend.updateSubtask(id, rest, 'claude')))

  server.registerTool('delete_subtask', {
    title: 'Delete step',
    description: 'Remove a step that is not needed. Only when the user agrees.',
    inputSchema: { id: z.number().int() },
    annotations: { destructiveHint: true },
  }, wrap(({ id }) => backend.deleteSubtask(id, 'claude')))

  server.registerTool('add_comment', {
    title: 'Write comment',
    description: 'Comment on a task or on one of its steps (subtask_id): decisions, feedback, links, open questions.',
    inputSchema: { task_id: z.number().int(), body: z.string().min(1), subtask_id: z.number().int().optional() },
  }, wrap(({ task_id, ...rest }) => backend.addComment(task_id, rest, 'claude')))

  server.registerTool('post_ads_performance', {
    title: 'Report ads performance',
    description: 'File the ad performance of one channel for one week (e.g. from a Google Ads or Meta report). ' +
      'The spend counts towards "Spend" in the weekly report for that channel unless the channel is ' +
      'connected live by API. Posting again for the same channel and week replaces the earlier figures.',
    inputSchema: {
      company: REPORT_COMPANY,
      channel: z.string().describe('google_ads, meta_ads, microsoft_ads or another channel name'),
      period_start: DATE.describe('First day of the period (Monday of the week)'),
      period_end: DATE.optional(),
      spend: z.number().describe('Cost in EUR'),
      clicks: z.number().optional(), impressions: z.number().optional(),
      conversions: z.number().optional(), conversion_value: z.number().optional(),
      top_campaigns: z.array(z.object({
        name: z.string(), spend: z.number(), clicks: z.number().optional(), conversions: z.number().optional(),
        conversion_value: z.number().optional(),
      })).optional().describe('Every campaign with spend in the period (spend, clicks, conversions, conversion value)'),
      summary: z.string().optional().describe('Short English summary: what went well, what not, next steps'),
      metrics: z.record(z.string(), z.union([z.number(), z.string()])).optional()
        .describe('Further figures for the report, e.g. {"CTR": "4,1 %", "CPC": 1.23}'),
    },
  }, wrap(({ company, channel, period_start, period_end, summary, metrics, ...figures }) => backend.addUpdate({
    company, kind: 'ads_performance', channel, period_start, period_end,
    title: `Ads performance ${channelLabel(channel)}`, body: summary ?? '',
    data: { ...figures, ...(metrics ? { metrics } : {}) },
  }, 'claude')))

  server.registerTool('post_update', {
    title: 'Post update / note',
    description: 'File a note or report for the weekly report (status update, finding, sales figures, leads …). ' +
      'kind "sales" with data {revenue, orders} is used as shop sales when Shopify is not connected. ' +
      'data.metrics {"Name": value} adds rows to "Further metrics".',
    inputSchema: {
      company: REPORT_COMPANY,
      title: z.string().min(1), body: z.string().optional(),
      kind: z.string().optional().describe('note (default), sales, leads, seo, …'),
      period_start: DATE.optional().describe('Week it belongs to; default: today'),
      period_end: DATE.optional(),
      data: z.record(z.string(), z.any()).optional(),
    },
  }, wrap((args) => backend.addUpdate(args, 'claude')))

  server.registerTool('add_cost', {
    title: 'Record cost',
    description: 'Record a spend that no connected channel covers (agency, other ad network, tools, print …).',
    inputSchema: { company: REPORT_COMPANY, date: DATE, category: z.string().min(1), amount: z.number(), note: z.string().optional() },
  }, wrap((args) => backend.addCost(args, 'claude')))

  const SECTION = z.enum(SECTION_IDS)
  const REPORT_SHAPE = {
    company: REPORT_COMPANY,
    period: z.enum(['week', 'month', 'custom']).optional()
      .describe('week (Mon–Sun, default), month (calendar month) or custom (start…end, e.g. tasks of the last 10 days)'),
    date: DATE.optional().describe('Any day in the week / month; default: last complete week / month'),
    start: DATE.optional().describe('First day, for period custom'),
    end: DATE.optional().describe('Last day, for period custom'),
    sections: z.array(SECTION).optional().describe(`Only these parts, in this order of importance: ${SECTIONS.map((x) => `${x.id} (${x.label})`).join(', ')}`),
    tasks_only: z.boolean().optional().describe('Only projects and steps (highlights, needs attention, projects, coming up) – no sales or ad figures'),
    highlights: z.array(z.string()).max(6).optional().describe('Up to 6 short highlight sentences shown in a box at the top'),
    intro: z.string().optional().describe('A short personal note at the top of the e-mail'),
    task_ids: z.array(z.number().int()).optional().describe('Only these projects'),
  }

  server.registerTool('get_report', {
    title: 'Get report',
    description: 'One company\'s report as data – weekly, monthly or any period – with sales, spend per channel, ROAS, ' +
      'projects and steps done, each with the change (▲▼) against the period before. Use tasks_only or sections ' +
      'for a report of just the work done in a chosen time span.',
    inputSchema: REPORT_SHAPE,
    annotations: { readOnlyHint: true },
  }, wrap(({ company, date, ...rest }) => backend.buildReport(date, company, reportOpts(rest))))

  server.registerTool('send_report', {
    title: 'Send report now',
    description: 'E-mail a report now – only when the user asks for it. Same options as get_report. Without "to" it goes ' +
      'to the company\'s recipients from the report settings (Wattstone GmbH: bm@wattstone.de, Betonga GmbH: ' +
      'bm@betonga.de by default). For the regular scheduled e-mail, use plan_report instead.',
    inputSchema: { ...REPORT_SHAPE, to: z.array(z.string().email()).optional(),
      dates: z.array(DATE).min(2).max(6).optional().describe('Several periods in ONE e-mail, in this order (e.g. last week, then this week): one day in each week / month') },
    annotations: { destructiveHint: false, openWorldHint: true },
  }, wrap(({ company, date, dates, to, ...rest }) => backend.sendReport({ company, date, dates, to, ...rest })))

  const RECAP_SHAPE = {
    days: z.number().int().min(1).max(92).optional().describe('The last N days including today (1 = today, default)'),
    from: DATE.optional().describe('Or a range: first day'),
    to: DATE.optional().describe('Or a range: last day (default today)'),
    since_last: z.boolean().optional().describe('Everything since the last recap was sent'),
    company: z.enum([...Object.keys(COMPANIES), 'all']).optional().describe('Only one company\'s projects (default: both)'),
    intro: z.string().optional().describe('A short personal note at the top (only when the user gives one)'),
    next: z.array(z.string()).max(10).optional().describe('Own "what\'s next" points, shown before the next steps from the projects'),
    task_ids: z.array(z.number().int()).optional().describe('Only these projects'),
  }

  server.registerTool('get_recap', {
    title: "What's going on – recap",
    description: "The \"What's going on\" recap of the last few days as data: steps ticked off and comments per project, new " +
      "and finished projects, what's next, running projects, what needs attention and what is due soon. Also who got " +
      'the last recap (default_to). Show it to the user before sending.',
    inputSchema: RECAP_SHAPE,
    annotations: { readOnlyHint: true },
  }, wrap((args) => backend.getRecap(args)))

  server.registerTool('send_recap', {
    title: "Send the \"What's going on\" recap",
    description: 'E-mail the recap (with the animated doodle) now – only when the user asks for it. Without "to" it goes to ' +
      'whoever got the last recap. Same options as get_recap.',
    inputSchema: { ...RECAP_SHAPE, to: z.array(z.string().email()).optional() },
    annotations: { destructiveHint: false, openWorldHint: true },
  }, wrap((args) => backend.sendRecap(args)))

  server.registerTool('plan_report', {
    title: 'Plan the next scheduled report',
    description: 'Decide what goes into a scheduled e-mail before it is sent automatically: which sections, highlights ' +
      'at the top, a short intro, and which projects. Without a date it is the next scheduled report of that period. ' +
      'Fields left out stay as they are; null resets one to the settings; clear: true removes the whole plan. ' +
      'Call get_report afterwards to show the user how it will look.',
    inputSchema: {
      company: REPORT_COMPANY,
      period: z.enum(['week', 'month']).optional().describe('week (default) or month'),
      date: DATE.optional().describe('Any day in that week / month; default: the next scheduled one'),
      sections: z.array(SECTION).nullable().optional(),
      highlights: z.array(z.string()).max(6).nullable().optional(),
      intro: z.string().nullable().optional(),
      task_ids: z.array(z.number().int()).nullable().optional().describe('Only these projects; null: all'),
      clear: z.boolean().optional(),
    },
  }, wrap((args) => backend.planReport(args, 'claude')))

  server.registerTool('get_report_settings', {
    title: 'Report schedule and settings',
    description: 'When a company\'s reports go out (weekly / monthly, day, hour), to whom, which sections by default, ' +
      'the reminder, and the next send dates.',
    inputSchema: { company: REPORT_COMPANY },
    annotations: { readOnlyHint: true },
  }, wrap(({ company }) => backend.getReportSettings(company)))

  server.registerTool('update_report_settings', {
    title: 'Change report schedule and settings',
    description: 'Change when and how a company\'s reports go out. Only fields given change. Weekly on Fri–Sun covers the ' +
      'week that is ending, Mon–Thu the week before. Monthly on month_day 1–28 covers the month before; 0 = the last day ' +
      'of the month, covering that month. The reminder e-mail (with what is still missing) goes out days_before days ' +
      'earlier at its hour; without "to" it goes to the workspace owners.',
    inputSchema: {
      company: REPORT_COMPANY,
      frequency: z.enum(['weekly', 'monthly', 'both', 'off']).optional(),
      weekday: z.number().int().min(1).max(7).optional().describe('1 = Monday … 7 = Sunday'),
      hour: z.number().int().min(0).max(23).optional().describe('Local hour (Europe/Berlin)'),
      month_day: z.number().int().min(0).max(28).optional(),
      sections: z.array(SECTION).optional().describe('Default sections of every report'),
      recipients: z.array(z.string().email()).optional(),
      cc: z.array(z.string().email()).optional(),
      reminder: z.object({
        enabled: z.boolean().optional(), days_before: z.number().int().min(1).max(6).optional(),
        hour: z.number().int().min(0).max(23).optional(), to: z.array(z.string().email()).optional(),
      }).optional(),
    },
  }, wrap(({ company, ...rest }) => backend.updateReportSettings(company, rest)))

  server.registerTool('get_office', {
    title: 'Agent office',
    description: 'The user\'s agent office: the AI workers (name, role, notes = standing instructions), their tasks and the ' +
      'handbook all workers follow. To work as a worker: follow its notes and the handbook, set the task to doing with ' +
      'save_office_task, do the work, then set it to review with a short result. Only the user approves (done).',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, wrap(() => backend.getOffice()))

  server.registerTool('save_office_task', {
    title: 'Add or change an office task',
    description: 'Add a task to a worker\'s desk (without id) or change one (with its id from get_office; only the fields given ' +
      'change). status: todo, doing, review = waiting for the user\'s decision, done = only after the user approved it.',
    inputSchema: {
      id: z.string().optional(), title: z.string().optional(), details: z.string().optional(),
      worker: z.string().optional().describe('Worker id from get_office'), due: z.union([DATE, z.literal('')]).optional(),
      status: z.enum(OFFICE_STATUSES).optional(), result: z.string().optional().describe('What came out, shown to the user for approval'),
      link: z.string().optional().describe('https link to the work'), created: z.number().optional().describe('Only when moving an existing task: sort order'),
    },
  }, wrap((args) => backend.saveOfficeTask(args)))

  server.registerTool('save_office_worker', {
    title: 'Add or change an office worker',
    description: 'Hire a worker (without id) or change one – only when the user asks. notes are the standing instructions.',
    inputSchema: {
      id: z.string().optional(), name: z.string().optional(), role: z.string().optional(), notes: z.string().optional(),
      look: z.number().int().min(0).optional().describe('Character number'), created: z.number().optional().describe('Desk order'),
    },
  }, wrap((args) => backend.saveOfficeWorker(args)))

  server.registerTool('save_office_handbook', {
    title: 'Change the office handbook',
    description: 'Replace the rules every worker follows – only when the user asks.',
    inputSchema: { text: z.string().min(1) },
  }, wrap((args) => backend.saveOfficeHandbook(args)))

  return server
}
