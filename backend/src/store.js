import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import pg from 'pg';

const completionKey = (date, id) => `${date}/${id}`;

export async function createStore({ databaseUrl, dataFile }) {
  if (databaseUrl) {
    const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
    try {
      await pool.query({ query_timeout: 10_000, text: `
        CREATE TABLE IF NOT EXISTS completions (
          chore_date text NOT NULL, chore_id text NOT NULL,
          completed_by text NOT NULL, completed_at text NOT NULL,
          PRIMARY KEY (chore_date, chore_id)
        );
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          id text PRIMARY KEY, endpoint text UNIQUE NOT NULL,
          person text NOT NULL, subscription jsonb NOT NULL
        );
        CREATE TABLE IF NOT EXISTS chart_transfers (
          singleton boolean PRIMARY KEY CHECK (singleton), records jsonb NOT NULL
        );
        INSERT INTO chart_transfers VALUES (true, '[]') ON CONFLICT DO NOTHING;
      ` });
    } catch (error) {
      await pool.end();
      const detail = error.code ??
        (error.message === 'Query read timeout' ? 'schema query timed out'
          : error.message?.includes('timeout') ? 'connection timed out' : 'connection or schema query failed');
      throw new Error(`PostgreSQL initialization failed (${detail}). Check DATABASE_URL, database availability, and schema permissions.`);
    }
    pool.on('error', error => console.error('Idle database connection error:', error.code));
    async function transact(run) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows: [{ records }] } = await client.query('SELECT records FROM chart_transfers WHERE singleton FOR UPDATE');
        const result = await run(client, records);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
    async function completions(client, start, end) {
        const { rows } = await client.query(`
          SELECT chore_date AS date, chore_id AS id, completed_by AS "completedBy",
                 completed_at AS "completedAt"
          FROM completions WHERE chore_date BETWEEN $1 AND $2
        `, [start, end]);
        return rows;
    }
    return {
      chart: run => transact(async (client, records) => {
        const before = JSON.stringify(records);
        const result = await run(records, (start, end) => completions(client, start, end));
        const after = JSON.stringify(records);
        if (after !== before) {
          await client.query('UPDATE chart_transfers SET records = $1 WHERE singleton', [after]);
        }
        return result;
      }),
      complete: (date, id, completedBy) => transact(async client => {
        const { rows } = await client.query(`
          INSERT INTO completions VALUES ($1, $2, $3, $4)
          ON CONFLICT (chore_date, chore_id) DO UPDATE SET chore_id = EXCLUDED.chore_id
          RETURNING completed_by AS "completedBy", completed_at AS "completedAt"
        `, [date, id, completedBy, new Date().toISOString()]);
        return rows[0];
      }),
      undo: (date, id) => transact(client =>
        client.query('DELETE FROM completions WHERE chore_date = $1 AND chore_id = $2', [date, id])),
      async saveSubscription(record) {
        await pool.query(`
          INSERT INTO push_subscriptions VALUES ($1, $2, $3, $4)
          ON CONFLICT (endpoint) DO UPDATE SET id = $1, person = $3, subscription = $4
        `, [record.id, record.subscription.endpoint, record.person, record.subscription]);
      },
      async subscriptions() {
        return (await pool.query('SELECT id, person, subscription FROM push_subscriptions')).rows;
      },
      async subscription(id) {
        return (await pool.query('SELECT id, person, subscription FROM push_subscriptions WHERE id = $1', [id])).rows[0];
      },
      async removeSubscription(id) {
        await pool.query('DELETE FROM push_subscriptions WHERE id = $1', [id]);
      },
      close: () => pool.end(),
    };
  }

  let data = { completions: {}, subscriptions: {} };
  if (dataFile) {
    try {
      data = JSON.parse(await readFile(dataFile, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await mkdir(dirname(dataFile), { recursive: true });
    }
  }
  data.transfers ??= [];
  let pending = Promise.resolve();
  const update = (mutate, changed = () => true) => {
    const next = pending.then(async () => {
      const copy = structuredClone(data);
      const result = await mutate(copy);
      if (dataFile && changed(data, copy)) {
        const temp = dataFile + '.tmp';
        await writeFile(temp, JSON.stringify(copy), { mode: 0o600 });
        await rename(temp, dataFile);
      }
      data = copy;
      return result;
    });
    pending = next.catch(() => {});
    return next;
  };
  return {
    chart: run => update(copy => run(copy.transfers, async (start, end) =>
      Object.values(copy.completions).filter(row => row.date >= start && row.date <= end)),
    (before, after) => JSON.stringify(before.transfers) !== JSON.stringify(after.transfers)),
    complete: (date, id, completedBy) => update(copy => {
      const row = copy.completions[completionKey(date, id)] ??= {
        date, id, completedBy, completedAt: new Date().toISOString(),
      };
      return { completedBy: row.completedBy, completedAt: row.completedAt };
    }),
    undo: (date, id) => update(copy => { delete copy.completions[completionKey(date, id)]; }),
    saveSubscription: record => update(copy => {
      for (const [id, previous] of Object.entries(copy.subscriptions)) {
        if (previous.subscription.endpoint === record.subscription.endpoint) delete copy.subscriptions[id];
      }
      copy.subscriptions[record.id] = record;
    }),
    async subscriptions() {
      return Object.values(data.subscriptions);
    },
    async subscription(id) {
      return Object.hasOwn(data.subscriptions, id) ? data.subscriptions[id] : undefined;
    },
    removeSubscription: id => update(copy => { delete copy.subscriptions[id]; }),
    async close() { await pending; },
  };
}
