/**
 * Files attached to projects (briefs, drafts, photos, invoices …).
 * The bytes live in FILES_DIR (default: a "files" folder next to the database,
 * so they sit on the same Render disk); the database keeps name, type and uploader.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { config } from './config.js'
import { getDb } from './db.js'
import { InputError } from './errors.js'
import { getTask } from './service.js'

export const MAX_SIZE = 20 * 1024 * 1024

const TYPES = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', heic: 'image/heic',
  txt: 'text/plain', csv: 'text/csv', md: 'text/markdown',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  zip: 'application/zip', mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg',
  ai: 'application/postscript', eps: 'application/postscript', psd: 'image/vnd.adobe.photoshop', indd: 'application/x-indesign',
}
export const ALLOWED = Object.keys(TYPES)
/** Shown in the browser instead of downloaded (sandboxed) */
const INLINE = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp'])

export function filesDir() {
  const dir = config.filesDir || (config.dbPath === ':memory:'
    ? path.join(tmpdir(), `report-files-${process.pid}`)
    : path.join(path.dirname(config.dbPath), 'files'))
  mkdirSync(dir, { recursive: true })
  return dir
}

const extOf = (name) => (name.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase()

/** A safe display name: no paths, no control characters */
function cleanName(raw) {
  let name = String(raw ?? '')
  try { name = decodeURIComponent(name) } catch { /* keep as is */ }
  name = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 200)
  if (!name || name.startsWith('.')) throw new InputError('Give the file a name (X-Filename header)')
  return name
}

export function listFiles(taskId) {
  return getDb().prepare('SELECT id, task_id, name, mime, size, uploaded_by, uploader_id, source, created_at FROM files WHERE task_id = ? ORDER BY id').all(Number(taskId))
}

export function getFile(id) {
  const f = getDb().prepare('SELECT * FROM files WHERE id = ?').get(Number(id))
  if (!f) throw new InputError(`File ${id} not found`)
  return f
}

/** → { file row, bytes, inline } */
export function readFile(id) {
  const f = getFile(id)
  return { file: f, bytes: readFileSync(path.join(filesDir(), f.stored_as)), inline: INLINE.has(extOf(f.name)) }
}

export function addFile(taskId, { name, bytes, uploadedBy = '', uploaderId = '', source = 'web' }) {
  const task = getTask(taskId)
  const clean = cleanName(name)
  const ext = extOf(clean)
  if (!TYPES[ext]) throw new InputError(`This file type is not allowed. Allowed: ${ALLOWED.join(', ')}`)
  if (!bytes?.length) throw new InputError('The file is empty')
  if (bytes.length > MAX_SIZE) throw new InputError('Files can be at most 20 MB')
  const storedAs = `${task.id}-${randomBytes(12).toString('hex')}.${ext}`
  writeFileSync(path.join(filesDir(), storedAs), bytes)
  const { lastInsertRowid } = getDb().prepare(`INSERT INTO files (task_id, name, mime, size, stored_as, uploaded_by, uploader_id, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(task.id, clean, TYPES[ext], bytes.length, storedAs, String(uploadedBy).slice(0, 100), String(uploaderId).slice(0, 100), source)
  getDb().prepare("UPDATE tasks SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(task.id)
  return listFiles(task.id).find((f) => f.id === Number(lastInsertRowid))
}

export function deleteFile(id) {
  const f = getFile(id)
  getDb().prepare('DELETE FROM files WHERE id = ?').run(f.id)
  rmSync(path.join(filesDir(), f.stored_as), { force: true })
  return { deleted: f.id }
}

/** Before a project is deleted: remove its files from disk */
export function deleteTaskFiles(taskId) {
  for (const f of getDb().prepare('SELECT id FROM files WHERE task_id = ?').all(Number(taskId))) deleteFile(f.id)
}
