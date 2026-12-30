/**
 * SQLite storage (Node's built-in node:sqlite, no native module to compile).
 *
 * tasks        projects: title, description, company, topic, status
 * subtasks     the ordered steps of a task; their progress is the task's progress
 * comments     comments on a task or one of its steps
 * task_events  every status change / note on a task (who, when, what)
 * updates      (per company) reports and notes pushed by Claude or people, e.g. the weekly
 *              Google Ads performance; `data` holds the figures as JSON
 * costs        (per company) manual spend entries (other ad channels, agencies, tools …)
 * reports      every report e-mail that went out (per company), so none is sent twice
 * report_settings  per company: when and how often the report goes out, which sections, reminder
 * report_plans     what Claude/you decided for one upcoming report: sections, highlights, intro
 * reminders    reminder e-mails already sent (one per upcoming report)
 * people       who signed in through the intranet and what they may do here
 * office       the agent office: workers, their tasks and the handbook (one JSON document each)
 * files        files attached to projects (the bytes live next to the database)
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { config } from './config.js'

export const TASK_STATUSES = ['open', 'in_progress', 'blocked', 'done']

let db

export function getDb() {
  if (db) return db
  if (config.dbPath !== ':memory:') mkdirSync(path.dirname(config.dbPath), { recursive: true })
  db = new DatabaseSync(config.dbPath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS tasks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      title       TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','blocked','done')),
      owner       TEXT NOT NULL DEFAULT '',
      due_date    TEXT,
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      done_at     TEXT
    );

    CREATE TABLE IF NOT EXISTS task_events (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      status     TEXT,
      note       TEXT NOT NULL DEFAULT '',
      source     TEXT NOT NULL DEFAULT 'web',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS updates (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      kind         TEXT NOT NULL DEFAULT 'note',
      channel      TEXT NOT NULL DEFAULT '',
      title        TEXT NOT NULL,
      body         TEXT NOT NULL DEFAULT '',
      data         TEXT NOT NULL DEFAULT '{}',
      period_start TEXT,
      period_end   TEXT,
      source       TEXT NOT NULL DEFAULT 'web',
      created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS costs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      date       TEXT NOT NULL,
      category   TEXT NOT NULL,
      amount     REAL NOT NULL,
      note       TEXT NOT NULL DEFAULT '',
      source     TEXT NOT NULL DEFAULT 'web',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS reports (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      week_start TEXT NOT NULL,
      kind       TEXT NOT NULL DEFAULT 'scheduled',
      recipients TEXT NOT NULL,
      data       TEXT NOT NULL,
      sent_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS subtasks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      position    INTEGER NOT NULL DEFAULT 0,
      title       TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','blocked','done')),
      note        TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      done_at     TEXT
    );

    CREATE TABLE IF NOT EXISTS comments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      subtask_id  INTEGER REFERENCES subtasks(id) ON DELETE CASCADE,
      author      TEXT NOT NULL DEFAULT '',
      body        TEXT NOT NULL,
      source      TEXT NOT NULL DEFAULT 'web',
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS report_settings (
      company    TEXT PRIMARY KEY,
      data       TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS report_plans (
      company      TEXT NOT NULL,
      period_kind  TEXT NOT NULL,
      period_start TEXT NOT NULL,
      data         TEXT NOT NULL,
      source       TEXT NOT NULL DEFAULT 'web',
      updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      PRIMARY KEY (company, period_kind, period_start)
    );

    CREATE TABLE IF NOT EXISTS reminders (
      company      TEXT NOT NULL,
      period_kind  TEXT NOT NULL,
      period_start TEXT NOT NULL,
      recipients   TEXT NOT NULL,
      sent_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      PRIMARY KEY (company, period_kind, period_start)
    );

    CREATE TABLE IF NOT EXISTS people (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL DEFAULT '',
      email      TEXT NOT NULL DEFAULT '',
      owner      INTEGER NOT NULL DEFAULT 0,
      perms      TEXT NOT NULL DEFAULT '[]',
      blocked    INTEGER NOT NULL DEFAULT 0,
      first_seen TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      last_seen  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS files (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      mime        TEXT NOT NULL DEFAULT 'application/octet-stream',
      size        INTEGER NOT NULL,
      stored_as   TEXT NOT NULL,
      uploaded_by TEXT NOT NULL DEFAULT '',
      uploader_id TEXT NOT NULL DEFAULT '',
      source      TEXT NOT NULL DEFAULT 'web',
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    -- "What's going on" recap e-mails: what they covered and who got them
    CREATE TABLE IF NOT EXISTS recaps (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      company    TEXT NOT NULL DEFAULT '',
      since      TEXT NOT NULL,
      until      TEXT NOT NULL,
      recipients TEXT NOT NULL,
      subject    TEXT NOT NULL DEFAULT '',
      data       TEXT NOT NULL DEFAULT '{}',
      sent_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS office (
      kind       TEXT NOT NULL,
      id         TEXT NOT NULL,
      data       TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      PRIMARY KEY (kind, id)
    );

    CREATE INDEX IF NOT EXISTS idx_files_task       ON files(task_id);
    CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events(task_id);
    CREATE INDEX IF NOT EXISTS idx_subtasks_task    ON subtasks(task_id, position);
    CREATE INDEX IF NOT EXISTS idx_comments_task    ON comments(task_id);
    CREATE INDEX IF NOT EXISTS idx_updates_period   ON updates(period_start);
    CREATE INDEX IF NOT EXISTS idx_costs_date       ON costs(date);
  `)
  // Columns added after the first release: add them to existing databases
  const cols = db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name)
  if (!cols.includes('company')) db.exec("ALTER TABLE tasks ADD COLUMN company TEXT NOT NULL DEFAULT ''")
  if (!cols.includes('topic')) db.exec("ALTER TABLE tasks ADD COLUMN topic TEXT NOT NULL DEFAULT ''")
  // What came out of a project (shown to the boss) and where to see it
  if (!cols.includes('result')) db.exec("ALTER TABLE tasks ADD COLUMN result TEXT NOT NULL DEFAULT ''")
  if (!cols.includes('link')) db.exec("ALTER TABLE tasks ADD COLUMN link TEXT NOT NULL DEFAULT ''")
  // Weekly figures and sent reports belong to one company (each has its own report)
  for (const table of ['updates', 'costs', 'reports']) {
    const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
    if (!have.includes('company')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN company TEXT NOT NULL DEFAULT ''`)
      // Before the split there was one report, for Wattstone
      db.exec(`UPDATE ${table} SET company = 'wattstone' WHERE company = ''`)
    }
  }
  // Betonzaun.de's company is Betonga GmbH
  db.exec("UPDATE tasks SET company = 'betonga' WHERE company = 'betonzaun'")
  db.exec('CREATE INDEX IF NOT EXISTS idx_reports_week_co ON reports(week_start, kind, company)')
  // Reports now cover a week, a month or any range; week_start holds the period's first day
  const rcols = db.prepare('PRAGMA table_info(reports)').all().map((c) => c.name)
  if (!rcols.includes('period_kind')) db.exec("ALTER TABLE reports ADD COLUMN period_kind TEXT NOT NULL DEFAULT 'week'")
  if (!rcols.includes('period_end')) db.exec('ALTER TABLE reports ADD COLUMN period_end TEXT')
  // Who wrote a comment (intranet id), so people can edit their own
  const ccols = db.prepare('PRAGMA table_info(comments)').all().map((c) => c.name)
  if (!ccols.includes('author_id')) db.exec("ALTER TABLE comments ADD COLUMN author_id TEXT NOT NULL DEFAULT ''")
  return db
}

/** For tests */
export function closeDb() {
  db?.close()
  db = undefined
}
