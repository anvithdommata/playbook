import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dataPath } from './data-path.mjs';
import { migrate, requireCurrentSchema } from './migrations.mjs';

// One Postgres dialect, two ways to run it:
// - DATABASE_URL set: a real Postgres server through a capped connection pool.
// - otherwise: PGlite, the same database engine embedded in this process (local use and tests).

// Millisecond timestamps, counts and sums all fit a JavaScript number.
const parsers = { 20: Number, 1700: Number };
const busyCodes = new Set(['57014', '53300', '57P01', '57P03', 'ECONNREFUSED', 'ECONNRESET']);

const numbered = new Map();
/** SQL here is written with `?`; Postgres wants $1, $2... */
function placeholders(sql) {
  let text = numbered.get(sql);
  if (!text) {
    let n = 0;
    text = sql.replace(/'[^']*'|\?/g, (part) => (part === '?' ? '$' + ++n : part));
    if (numbered.size < 1000) numbered.set(sql, text);
  }
  return text;
}

const positive = (name, fallback) => {
  const n = Number(process.env[name] || fallback);
  if (!Number.isInteger(n) || n < 1) throw Error('Invalid ' + name);
  return n;
};

async function connectServer(connectionString, max) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    connectionString,
    max: max ?? positive('PG_POOL_MAX', 10),
    connectionTimeoutMillis: positive('PG_CONNECT_TIMEOUT_MS', 5000),
    statement_timeout: positive('PG_STATEMENT_TIMEOUT_MS', 10000),
    idle_in_transaction_session_timeout: 15000,
    types: { getTypeParser: (oid, format) => parsers[oid] || pg.types.getTypeParser(oid, format) },
  });
  pool.on('error', (error) => console.error('Idle database connection failed:', error.code));
  const wrap = (client) => ({
    query: (sql, args) => client.query(sql, args),
    exec: (sql) => client.query(sql),
  });
  return {
    ...wrap(pool),
    async begin(work) {
      const client = await pool.connect();
      let broken;
      try {
        await client.query('BEGIN');
        const result = await work(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch((failure) => (broken = failure));
        throw error;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

/** An embedded database is damaged if two processes open it, so the first one keeps a lock file. */
export function lockDirectory(directory) {
  if (statSync(directory, { throwIfNoEntry: false })?.isFile())
    throw Error(directory + ' is a file. Old SQLite data is brought across with npm run import:sqlite.');
  mkdirSync(directory, { recursive: true });
  const file = directory + '.lock';
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const owner = Number(readFileSync(file, 'utf8'));
    if (running(owner)) throw Error(`The database is in use by process ${owner}. Stop the app first (lock: ${file}).`);
    writeFileSync(file, String(process.pid));
  }
  return () => rmSync(file, { force: true });
}
function running(pid) {
  try {
    return pid > 0 && process.kill(pid, 0);
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function connectEmbedded(directory) {
  const { PGlite } = await import('@electric-sql/pglite');
  const unlock = directory && lockDirectory(directory);
  const lite = new PGlite({ dataDir: directory, parsers });
  try {
    await lite.waitReady;
  } catch (error) {
    unlock?.();
    throw error;
  }
  const wrap = (client) => ({
    query: async (sql, args) => {
      const result = await client.query(sql, args);
      return { rows: result.rows, rowCount: result.affectedRows };
    },
    exec: (sql) => client.exec(sql),
  });
  return {
    ...wrap(lite),
    begin: (work) => lite.transaction((client) => work(wrap(client))),
    close: () => lite.close().finally(() => unlock?.()),
  };
}

/**
 * ':memory:' is a private throwaway database. Embedded databases migrate themselves.
 * A server is migrated once by `npm run migrate`; app servers only check that it is current.
 */
export async function openDatabase(
  target = process.env.DATABASE_URL || process.env.DATABASE_PATH || dataPath('postgres'),
  { max, migrations = 'auto' } = {},
) {
  const server = /^postgres(ql)?:\/\//.test(target);
  if (!server && process.env.NODE_ENV === 'production')
    throw Error('Production requires a postgres:// DATABASE_URL');
  const driver = server
    ? await connectServer(target, max)
    : await connectEmbedded(target === ':memory:' ? undefined : target);
  const active = new AsyncLocalStorage();
  const query = async (sql, args) => {
    try {
      return await (active.getStore() ?? driver).query(
        placeholders(sql),
        args.map((value) => (value === undefined ? null : value)),
      );
    } catch (error) {
      throw translate(error);
    }
  };
  const db = {
    embedded: !server,
    isOpen: true,
    one: async (sql, ...args) => (await query(sql, args)).rows[0],
    all: async (sql, ...args) => (await query(sql, args)).rows,
    /** Returns the number of rows changed. */
    run: async (sql, ...args) => (await query(sql, args)).rowCount,
    /** Several statements, no parameters. */
    exec: async (sql) => {
      await (active.getStore() ?? driver).exec(sql);
    },
    /**
     * Queries made inside `work` use this transaction. `lock` makes transactions with the same
     * name take turns, so a rule checked inside stays true until commit. Different names run at once.
     */
    async transaction(work, lock) {
      if (active.getStore()) throw Error('Transactions cannot be nested');
      for (let attempt = 1; ; attempt++) {
        try {
          return await driver.begin((client) =>
            active.run(client, async () => {
              if (lock) await db.one('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', lock);
              return work();
            }),
          );
        } catch (error) {
          if (error.code !== '40P01' || attempt === 3) throw translate(error);
        }
      }
    },
    async close() {
      db.isOpen = false;
      await driver.close();
    },
  };
  try {
    if (migrations === 'auto' && server) await requireCurrentSchema(db);
    else if (migrations !== 'none') await migrate(db);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

/** Database failures a client can act on become ordinary API errors; the rest stay internal. */
function translate(error) {
  if (error.status) return error;
  if (error.code === '23505')
    return Object.assign(Error('This was already saved. Refresh and try again.', { cause: error }), {
      status: 409,
      code: 'CONFLICT',
    });
  if (['22021', '22P05'].includes(error.code))
    return Object.assign(Error('Text contains unsupported characters', { cause: error }), {
      status: 400,
      code: 'VALIDATION',
    });
  if (busyCodes.has(error.code) || /timeout exceeded when trying to connect|Connection terminated/.test(error.message))
    return Object.assign(Error('The service is busy. Try again shortly.', { cause: error }), {
      status: 503,
      code: 'UNAVAILABLE',
    });
  return error;
}
