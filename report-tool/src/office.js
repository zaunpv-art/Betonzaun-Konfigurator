/**
 * The agent office: AI workers with a role and standing instructions, and their task board.
 * Shown on the "Office" tab (src/web/office.html); Claude reads and updates it through the connector.
 * Each entry is one JSON document, limited to the fields below.
 */
import { randomUUID } from 'node:crypto'
import { getDb } from './db.js'
import { InputError } from './errors.js'

export const OFFICE_STATUSES = ['todo', 'doing', 'review', 'done']

const FIELDS = {
  workers: { name: 24, role: 60, notes: 4000, look: 'number', created: 'number' },
  tasks: {
    title: 200, details: 4000, worker: 64, due: 'date', status: 'status', result: 4000, link: 'link', feedback: 4000,
    created: 'number', updated: 'number',
  },
  meta: { text: 8000, note: 500 },
}
const REQUIRED = { workers: ['name', 'role'], tasks: ['title', 'worker'], meta: [] }

function clean(kind, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('Expected an object')
  const out = {}
  for (const [key, type] of Object.entries(FIELDS[kind])) {
    const v = input[key]
    if (v === undefined || v === null) continue
    if (type === 'number') {
      if (!Number.isFinite(v)) throw new InputError(`${key} must be a number`)
      out[key] = v
      continue
    }
    if (typeof v !== 'string') throw new InputError(`${key} must be text`)
    const s = v.trim()
    if (typeof type === 'number' && s.length > type) throw new InputError(`${key} can have at most ${type} characters`)
    if (type === 'date' && s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new InputError(`${key} must be YYYY-MM-DD`)
    if (type === 'status' && !OFFICE_STATUSES.includes(s)) throw new InputError(`status must be one of ${OFFICE_STATUSES.join(', ')}`)
    if (type === 'link' && s && !(s.length <= 1000 && /^https:\/\//.test(s))) throw new InputError('link must start with https://')
    out[key] = s
  }
  return out
}

function check(kind, id) {
  if (!Object.hasOwn(FIELDS, kind)) throw new InputError('Unknown kind of office entry')
  if (!/^[\w-]{1,64}$/.test(String(id))) throw new InputError('Invalid id')
}

const rows = (kind) => getDb().prepare('SELECT id, data FROM office WHERE kind = ?').all(kind)
  .map((r) => ({ ...JSON.parse(r.data), id: r.id })).sort((a, b) => (a.created || 0) - (b.created || 0))
const find = (kind, id) => {
  const r = getDb().prepare('SELECT data FROM office WHERE kind = ? AND id = ?').get(kind, id)
  return r ? JSON.parse(r.data) : null
}

export function getOffice() {
  return { workers: rows('workers'), tasks: rows('tasks'), note: find('meta', 'office')?.note ?? '', handbook: find('meta', 'handbook')?.text ?? '' }
}

/** Creates or replaces an entry; with merge, only the given fields change and the entry must exist */
export function putOffice(kind, id, input, { merge = false } = {}) {
  check(kind, id)
  const old = find(kind, id)
  if (merge && !old) throw new InputError(`Office entry ${id} not found`)
  const data = { ...(merge ? old : {}), ...clean(kind, input) }
  for (const key of REQUIRED[kind]) if (!data[key]) throw new InputError(`${key} is required`)
  if (kind === 'tasks') data.status ??= 'todo'
  if (kind !== 'meta') data.created ??= Date.now()
  getDb().prepare(`INSERT INTO office (kind, id, data) VALUES (?, ?, ?)
    ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
    .run(kind, id, JSON.stringify(data))
  return { ...data, id }
}

export function deleteOffice(kind, id) {
  check(kind, id)
  const { changes } = getDb().prepare('DELETE FROM office WHERE kind = ? AND id = ?').run(kind, id)
  if (!changes) throw new InputError(`Office entry ${id} not found`)
  return { deleted: id }
}

// For the Claude connector: an id that exists is changed, otherwise the entry is added
const upsert = (kind, { id = randomUUID(), ...input }) => {
  check(kind, id)
  return putOffice(kind, id, input, { merge: Boolean(find(kind, id)) })
}
export function saveOfficeWorker(input) {
  const isNew = !input.id || !find('workers', input.id)
  return upsert('workers', isNew && input.look === undefined ? { ...input, look: rows('workers').reduce((n, w) => Math.max(n, (w.look ?? 0) + 1), 0) } : input)
}
export function saveOfficeTask(input) {
  if (input.worker !== undefined && !find('workers', input.worker)) throw new InputError(`Worker ${input.worker} not found – look up ids with get_office`)
  return upsert('tasks', { ...input, updated: Date.now() })
}
export const saveOfficeHandbook = ({ text }) => putOffice('meta', 'handbook', { text })
