import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
const cache = globalThis as unknown as {
  dbPool?: pg.Pool;
  dbLocal?: Promise<PGlite>;
  dbReady?: Promise<void>;
};

export async function sql<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  await ready();
  if (databaseUrl !== "") {
    return queryPostgres<T>(text, params);
  }
  const building =
    process.env.npm_lifecycle_event === "build" ||
    process.env.NEXT_PHASE === "phase-production-build";
  if (published && !building) {
    throw new Error(
      "DATABASE_URL is not set: declare the database in cursor-app.json and publish again",
    );
  }
  cache.dbLocal ??= startLocal().catch((error: unknown) => {
    cache.dbLocal = undefined;
    throw error;
  });
  return (await (await cache.dbLocal).query<T>(text, params)).rows;
}

async function ready(): Promise<void> {
  cache.dbReady ??= boot().catch((error: unknown) => {
    cache.dbReady = undefined;
    throw error;
  });
  await cache.dbReady;
}

async function boot(): Promise<void> {
  if (databaseUrl !== "") {
    await applyPgMigrations(pgPool());
    return;
  }
  const building =
    process.env.npm_lifecycle_event === "build" ||
    process.env.NEXT_PHASE === "phase-production-build";
  if (published && !building) {
    throw new Error(
      "DATABASE_URL is not set: declare the database in cursor-app.json and publish again",
    );
  }
  cache.dbLocal ??= startLocal().catch((error: unknown) => {
    cache.dbLocal = undefined;
    throw error;
  });
  await cache.dbLocal;
}

function pgPool(): pg.Pool {
  if (!cache.dbPool) {
    const pool = new pg.Pool({
      connectionString: databaseUrl,
      // Leave spare connections so dashboard reads are not queued behind sync writes.
      max: 8,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
      keepAlive: true,
    });
    pool.on("error", () => {
      if (cache.dbPool === pool) cache.dbPool = undefined;
    });
    cache.dbPool = pool;
  }
  return cache.dbPool;
}

async function queryPostgres<T>(text: string, params: unknown[]): Promise<T[]> {
  try {
    return (await pgPool().query(text, params)).rows as T[];
  } catch (error) {
    if (!isDroppedConnection(error)) throw error;
    const pool = cache.dbPool;
    cache.dbPool = undefined;
    await pool?.end().catch(() => undefined);
    return (await pgPool().query(text, params)).rows as T[];
  }
}

function isDroppedConnection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Connection terminated|ECONNRESET|EPIPE|connection timeout/i.test(message);
}

async function applyPgMigrations(pool: pg.Pool): Promise<void> {
  await pool.query(
    "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  const done = new Set(
    (await pool.query<{ name: string }>("select name from schema_migrations")).rows.map(
      (r) => r.name,
    ),
  );
  const files = (await readdir("migrations").catch(() => []))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files.filter((f) => !done.has(f))) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(await readFile(`migrations/${file}`, "utf8"));
      await client.query("insert into schema_migrations (name) values ($1)", [file]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }
}

async function startLocal(): Promise<PGlite> {
  const dir = process.env.PGLITE_PATH?.trim() || ".pglite";
  const db = new PGlite(dir);
  try {
    // PGlite is Postgres, not SQLite, so WAL pragmas do not apply.
    // Keep each statement short; sync and translation yield between chunks
    // so a dashboard read is not stuck behind a long write burst.
    await db.exec("create table if not exists schema_migrations (name text primary key)");
    const done = new Set(
      (await db.query<{ name: string }>("select name from schema_migrations")).rows.map(
        (r) => r.name,
      ),
    );
    const files = (await readdir("migrations").catch(() => []))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const file of files.filter((f) => !done.has(f))) {
      const migration = await readFile(`migrations/${file}`, "utf8");
      await db.transaction(async (tx) => {
        await tx.exec(migration);
        await tx.query("insert into schema_migrations (name) values ($1)", [file]);
      });
    }
    return db;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}
