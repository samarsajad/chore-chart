import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import pg from 'pg';

export async function createStore({ databaseUrl, dataFile }) {
  if (databaseUrl) {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS completions (
          chore_date text NOT NULL, chore_id text NOT NULL,
          completed_by text NOT NULL, completed_at text NOT NULL,
          PRIMARY KEY (chore_date, chore_id)
        );
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          id text PRIMARY KEY, endpoint text UNIQUE NOT NULL,
          person text NOT NULL, subscription jsonb NOT NULL
        );
      `);
    } catch (error) {
      await pool.end();
      throw error;
    }
    pool.on('error', error => console.error('Idle database connection error:', error.code));
    return {
      async completions(start, end) {
        const { rows } = await pool.query(`
          SELECT chore_date AS date, chore_id AS id, completed_by AS "completedBy",
                 completed_at AS "completedAt"
          FROM completions WHERE chore_date BETWEEN $1 AND $2
        `, [start, end]);
        return rows;
      },
      async complete(date, id, completedBy) {
        const { rows } = await pool.query(`
          INSERT INTO completions VALUES ($1, $2, $3, $4)
          ON CONFLICT (chore_date, chore_id) DO UPDATE SET chore_id = EXCLUDED.chore_id
          RETURNING completed_by AS "completedBy", completed_at AS "completedAt"
        `, [date, id, completedBy, new Date().toISOString()]);
        return rows[0];
      },
      async undo(date, id) {
        await pool.query('DELETE FROM completions WHERE chore_date = $1 AND chore_id = $2', [date, id]);
      },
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
  let pending = Promise.resolve();
  const update = mutate => {
    const next = pending.then(async () => {
      const copy = structuredClone(data);
      const result = mutate(copy);
      if (dataFile) {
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
    async completions(start, end) {
      return Object.values(data.completions).filter(row => row.date >= start && row.date <= end);
    },
    complete: (date, id, completedBy) => update(copy => {
      const row = copy.completions[`${date}/${id}`] ??= {
        date, id, completedBy, completedAt: new Date().toISOString(),
      };
      return { completedBy: row.completedBy, completedAt: row.completedAt };
    }),
    undo: (date, id) => update(copy => { delete copy.completions[`${date}/${id}`]; }),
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
