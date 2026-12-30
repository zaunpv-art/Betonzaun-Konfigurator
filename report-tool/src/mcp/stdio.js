#!/usr/bin/env node
/**
 * Local MCP bridge for Claude Desktop / Claude Code: speaks MCP over stdio and
 * forwards every call to the HTTP API of the deployed report tool.
 *
 *   REPORT_URL=https://report.example.de REPORT_API_KEY=… node src/mcp/stdio.js
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createMcpServer } from './tools.js'

const base = (process.env.REPORT_URL || 'http://localhost:8787').replace(/\/$/, '')
const key = process.env.REPORT_API_KEY || ''

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Report-Source': 'claude' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
  return json
}
const qs = (o) => {
  const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null))
  return p.size ? `?${p}` : ''
}

const remote = {
  listTasks: ({ status, owner, company, topic, includeDone }) =>
    call('GET', `/api/tasks${qs({ status, owner, company, topic, include_done: includeDone })}`),
  getTask: (id) => call('GET', `/api/tasks/${id}`),
  createTask: (input) => call('POST', '/api/tasks', input),
  updateTask: (id, input) => call('PATCH', `/api/tasks/${id}`, input),
  addSubtasks: (id, subtasks, { position } = {}) => call('POST', `/api/tasks/${id}/subtasks`, { subtasks, position }),
  updateSubtask: (id, input) => call('PATCH', `/api/subtasks/${id}`, input),
  deleteSubtask: (id) => call('DELETE', `/api/subtasks/${id}`),
  addComment: (id, input) => call('POST', `/api/tasks/${id}/comments`, input),
  addUpdate: (input) => call('POST', '/api/updates', input),
  addCost: (input) => call('POST', '/api/costs', input),
  buildReport: (date, company, o = {}) => call('POST', '/api/report/build', { company, date, ...o }),
  sendReport: (input) => call('POST', '/api/report/send', input),
  getRecap: (o = {}) => call('GET', `/api/recap${qs({ company: o.company, days: o.days, from: o.from, to: o.to, since_last: o.since_last })}`),
  sendRecap: (input) => call('POST', '/api/recap/send', input),
  planReport: (input) => call('PUT', '/api/report-plan', input),
  getReportSettings: (company) => call('GET', `/api/report-settings/${company}`),
  getOffice: () => call('GET', '/api/office'),
  saveOfficeWorker: (input) => call('POST', '/api/office/save', { ...input, kind: 'worker' }),
  saveOfficeTask: (input) => call('POST', '/api/office/save', { ...input, kind: 'task' }),
  saveOfficeHandbook: (input) => call('POST', '/api/office/save', { ...input, kind: 'handbook' }),
  updateReportSettings: (company, input) => call('PUT', `/api/report-settings/${company}`, input),
}

await createMcpServer(remote).connect(new StdioServerTransport())
