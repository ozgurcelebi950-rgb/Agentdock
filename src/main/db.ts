import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

const MIGRATIONS = [
  `
  CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
    opened_at INTEGER NOT NULL, delivery TEXT NOT NULL DEFAULT 'manual', context TEXT NOT NULL DEFAULT '', layout TEXT);
  CREATE TABLE agents (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL,
    provider TEXT NOT NULL, flag INTEGER NOT NULL, config TEXT NOT NULL, chat_id TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE TABLE chats (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, title TEXT NOT NULL,
    session_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE items (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, turn_id TEXT NOT NULL,
    created_at INTEGER NOT NULL, body TEXT NOT NULL);
  CREATE INDEX items_chat ON items(chat_id);
  CREATE TABLE turns (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, chat_id TEXT NOT NULL,
    cwd TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, start_tree TEXT, end_tree TEXT);
  CREATE TABLE changes (id TEXT PRIMARY KEY, turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE, path TEXT NOT NULL,
    status TEXT NOT NULL, attribution TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL);
  CREATE TABLE messages (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, from_id TEXT NOT NULL,
    to_id TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, reply_to TEXT, state TEXT NOT NULL, hops INTEGER NOT NULL,
    read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
  CREATE TABLE memory (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, key TEXT NOT NULL, value TEXT NOT NULL,
    author TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (project_id, key));
  CREATE TABLE permission_log (id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, type TEXT NOT NULL, subject TEXT NOT NULL, decision TEXT NOT NULL, by TEXT NOT NULL, reason TEXT NOT NULL);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE secrets (key TEXT PRIMARY KEY, value BLOB NOT NULL);
  `,
  'ALTER TABLE projects ADD COLUMN folder_locks INTEGER NOT NULL DEFAULT 1;',
  `CREATE TABLE shared (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, author TEXT NOT NULL,
    to_name TEXT, note TEXT, created_at INTEGER NOT NULL, PRIMARY KEY (project_id, name));`,
]

export type Row = Record<string, SQLInputValue>

export class Db {
  private sql: DatabaseSync

  constructor(file: string) {
    this.sql = new DatabaseSync(file)
    this.sql.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;')
    const { user_version: version } = this.sql.prepare('PRAGMA user_version').get() as { user_version: number }
    for (let i = version; i < MIGRATIONS.length; i++) {
      this.sql.exec(`BEGIN; ${MIGRATIONS[i]} PRAGMA user_version = ${i + 1}; COMMIT;`)
    }
  }

  all<T = any>(query: string, ...params: SQLInputValue[]): T[] {
    return this.sql.prepare(query).all(...params) as T[]
  }

  get<T = any>(query: string, ...params: SQLInputValue[]): T | undefined {
    return this.sql.prepare(query).get(...params) as T | undefined
  }

  run(query: string, ...params: SQLInputValue[]): void {
    this.sql.prepare(query).run(...params)
  }

  insert(table: string, row: Row): void {
    const keys = Object.keys(row)
    this.run(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...Object.values(row))
  }

  update(table: string, id: string, row: Row): void {
    this.run(`UPDATE ${table} SET ${Object.keys(row).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(row), id)
  }

  close(): void {
    this.sql.close()
  }
}
