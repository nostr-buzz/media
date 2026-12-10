import type { Client } from "@libsql/client";
import { dirname, join } from "@std/path";

let _client: Client | null = null;

export interface DbConfig {
  // Local SQLite path. Used when url is not set.
  path: string;
  // Remote libSQL / Turso URL. When present, path is ignored.
  url?: string;
  // Auth token for remote libSQL / Turso. Not required for local sqld.
  authToken?: string;
}

/** Returns true when the config points at a remote (non-file:) libSQL server. */
export function isRemoteDb(config: DbConfig): boolean {
  return config.url !== undefined;
}

export async function initDb(config: DbConfig): Promise<Client> {
  const remote = isRemoteDb(config);
  let client: Client;

  if (remote) {
    const { createClient } = await import("@libsql/client");
    client = createClient({ url: config.url!, authToken: config.authToken });
  } else {
    const { createClient } = await import("@libsql/client/sqlite3");
    // Ensure the parent directory exists for local SQLite
    const dir = dirname(config.path);
    await Deno.mkdir(dir, { recursive: true });
    client = createClient({ url: `file:${config.path}` });
  }

  await runMigrations(client);

  // WAL mode and related pragmas are SQLite-only — skip for remote libSQL
  if (!remote) {
    await client.execute("PRAGMA journal_mode=WAL");
    await client.execute("PRAGMA synchronous=NORMAL");
    await client.execute("PRAGMA foreign_keys=ON");
  }

  _client = client;
  return client;
}

/**
 * Run pending migrations in alphabetical (numeric) order and record each applied
 * file in schema_migrations so one-time statements (backfills, seeds) never re-run.
 * Files 001-006 predate tracking and are idempotent, so on an existing database
 * the first tracked boot re-executes them harmlessly and records them.
 */
export async function runMigrations(client: Client): Promise<void> {
  await client.execute(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied INTEGER NOT NULL)",
  );
  const applied = new Set(
    (await client.execute("SELECT name FROM schema_migrations")).rows.map((row) => row[0] as string),
  );

  const migrationsDir = new URL("./migrations/", import.meta.url);
  const entries: string[] = [];
  for await (const entry of Deno.readDir(migrationsDir)) {
    if (entry.isFile && entry.name.endsWith(".sql")) {
      entries.push(entry.name);
    }
  }
  entries.sort();

  for (const name of entries) {
    if (applied.has(name)) continue;
    const sql = await Deno.readTextFile(
      new URL(join("./migrations/", name), import.meta.url),
    );
    const statements = sql
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    while (true) {
      try {
        await client.batch([...statements, {
          sql: "INSERT OR IGNORE INTO schema_migrations (name, applied) VALUES (?, ?)",
          args: [name, Math.floor(Date.now() / 1000)],
        }], "write");
        break;
      } catch (error) {
        // A batch uses the client's original connection, including for SQLite
        // :memory:. An unsuccessful batch rolls back before this fallback.
        if (
          !(error instanceof Error) || !("statementIndex" in error) || typeof error.statementIndex !== "number" ||
          !/duplicate column name/i.test(error.message)
        ) {
          throw error;
        }
        const statement = statements[error.statementIndex];
        const operation = statement?.replace(/^(?:--[^\n]*\n\s*)+/, "");
        if (!operation || !/^ALTER\s+TABLE\s+\S+\s+ADD\s+COLUMN\s/i.test(operation)) throw error;
        // Pre-tracking databases may already have the additive column. Rerun
        // the migration without the single statement that tried to recreate it.
        statements.splice(error.statementIndex, 1);
      }
    }
  }
}

export function getDb(): Client {
  if (!_client) {
    throw new Error("Database not initialized. Call initDb() first.");
  }
  return _client;
}
