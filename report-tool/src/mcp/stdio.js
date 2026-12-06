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
  listTasks: ({ status, owner, includeDone }) => call('GET', `/api/tasks${qs({ status, owner, include_done: includeDone })}`),
  createTask: (input) => call('POST', '/api/tasks', input),
  updateTask: (id, input) => call('PATCH', `/api/tasks/${id}`, input),
  addUpdate: (input) => call('POST', '/api/updates', input),
  addCost: (input) => call('POST', '/api/costs', input),
  buildReport: (week) => call('GET', `/api/report${qs({ week })}`),
  sendReport: (input) => call('POST', '/api/report/send', input),
}

await createMcpServer(remote).connect(new StdioServerTransport())
