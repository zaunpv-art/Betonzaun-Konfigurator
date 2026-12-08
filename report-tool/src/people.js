/**
 * Who may do what in the workspace.
 *
 * Who can open it at all is decided in the intranet (permission "reports.view";
 * "reports.manage" makes someone an owner). Everyone who has opened the tile once is
 * listed here, and an owner decides what each member may do. New members can only look.
 * An owner can also block a member here without touching the intranet.
 */
import { getDb } from './db.js'
import { InputError } from './errors.js'

export const PERMS = [
  { id: 'comment', short: 'Comment', label: 'Write comments' },
  { id: 'create', short: 'Create', label: 'Create projects' },
  { id: 'edit', short: 'Edit', label: 'Edit projects and tick off steps' },
  { id: 'files', short: 'Files', label: 'Upload files' },
  { id: 'delete', short: 'Delete', label: 'Delete projects, steps and other people\'s comments or files' },
  { id: 'report', short: 'Reports', label: 'Reports: send, schedule, plan, add figures and costs' },
]
export const PERM_IDS = PERMS.map((p) => p.id)
/** Owners, the API key, the dashboard password and Claude can do everything */
export const ALL = [...PERM_IDS, 'people']

const row = (id) => getDb().prepare('SELECT * FROM people WHERE id = ?').get(String(id))
const shape = (r) => r && ({
  id: r.id, name: r.name, email: r.email, owner: Boolean(r.owner), blocked: Boolean(r.blocked),
  perms: r.owner ? ALL : JSON.parse(r.perms), first_seen: r.first_seen, last_seen: r.last_seen,
})

/** Called on every sign-in from the intranet: records the person and whether they are an owner */
export function recordSignIn({ id, name, email, owner }) {
  getDb().prepare(`INSERT INTO people (id, name, email, owner) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, email = excluded.email, owner = excluded.owner,
      last_seen = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(String(id), String(name ?? ''), String(email ?? ''), owner ? 1 : 0)
  return shape(row(id))
}

export const getPerson = (id) => shape(row(id))

/** What a signed-in person may do now; null if they may not use the workspace */
export function permsFor(session) {
  if (!session) return null
  const p = row(session.id)
  if (!p) return session.role === 'owner' ? ALL : [] // signed in before the people list existed
  if (p.owner) return ALL
  if (p.blocked) return null
  return JSON.parse(p.perms)
}

export function listPeople() {
  return {
    perms: PERMS,
    people: getDb().prepare('SELECT * FROM people ORDER BY owner DESC, name COLLATE NOCASE').all().map(shape),
  }
}

/** input: { perms?: string[], blocked?: boolean } – owners are managed in the intranet */
export function updatePerson(id, input = {}) {
  const p = row(id)
  if (!p) throw new InputError(`Person ${id} not found`)
  if (p.owner) throw new InputError('Owners can do everything; change that in the intranet ("Projekte & Wochenberichte bearbeiten")')
  if (input.perms !== undefined) {
    if (!Array.isArray(input.perms)) throw new InputError('perms must be a list')
    const bad = input.perms.filter((x) => !PERM_IDS.includes(x))
    if (bad.length) throw new InputError(`unknown permission(s): ${bad.join(', ')} – use ${PERM_IDS.join(', ')}`)
    getDb().prepare('UPDATE people SET perms = ? WHERE id = ?').run(JSON.stringify(PERM_IDS.filter((x) => input.perms.includes(x))), p.id)
  }
  if (input.blocked !== undefined) getDb().prepare('UPDATE people SET blocked = ? WHERE id = ?').run(input.blocked ? 1 : 0, p.id)
  return shape(row(id))
}
