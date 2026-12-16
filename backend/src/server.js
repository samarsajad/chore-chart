import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { addDays, isDate, localClock, people, scheduleDay, weekStart } from './schedule.js';
import { createStore } from './store.js';
import { createPush, deliver, startReminders, validSubscription } from './push.js';
import { allocatePaybacks, assignmentChanges, cancelTransfer, createTransfers, transferLog } from './transfers.js';

export function createApp({ store, push, timezone, frontendOrigin, trustProxy = false }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  const allowedOrigins = frontendOrigin.split(',')
    .map(origin => origin.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);
  app.use(cors({ origin: allowedOrigins }));
  app.use(express.json({ limit: '8kb' }));
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  const householdToday = () => localClock(new Date(), timezone).date;

  async function loadDays(start, count, today, includeTransfers = false) {
    return store.chart(async (records, completions) => {
      await allocatePaybacks(records, completions, today);
      const changes = assignmentChanges(records);
      const rows = await completions(start, addDays(start, count - 1));
      const byKey = new Map(rows.map(({ date, id, ...completion }) => [`${date}/${id}`, completion]));
      const days = Array.from({ length: count }, (_, index) => {
        const date = addDays(start, index);
        return { date, chores: scheduleDay(date, changes).map(chore => ({
          ...chore, completion: byKey.get(`${date}/${chore.id}`) ?? null,
        })) };
      });
      return { days, ...(includeTransfers ? { transfers: await transferLog(records, completions) } : {}) };
    });
  }

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/week', async (req, res) => {
    const today = householdToday();
    const date = req.query.date ?? today;
    if (!isDate(date) || date < '1900-01-08' || date > '9999-12-24') {
      return res.status(400).json({ error: 'Choose a valid date.' });
    }
    const start = weekStart(date);
    res.json({ today, timezone, start, ...await loadDays(start, 7, today, true) });
  });

  app.post('/api/transfers', async (req, res) => {
    const result = await store.chart((records, completions) =>
      createTransfers(records, completions, householdToday(), req.body ?? {}));
    if (result.error) return res.status(result.status).json({ error: result.error });
    const { created } = result;
    res.status(201).json({ transfers: created });
    if (push) void notifyTransfer(created).catch(error => {
      console.error('Transfer notification failed:', error.code ?? error.name);
    });
  });

  async function notifyTransfer(created) {
    const [{ from, to, chore, id }] = created;
    const count = created.length;
    const dates = [...new Set(created.flatMap(({ payback }) => payback ? [payback.date] : []))].sort();
    const remaining = created.filter(({ payback }) => !payback).length;
    const body = [
      dates.length ? `You’ll hand back ${count - remaining} on ${dates.join(', ')}.` : '',
      remaining ? `${remaining} more to hand back when available.` : '',
    ].filter(Boolean).join(' ');
    const results = await Promise.allSettled((await store.subscriptions()).filter(record => record.person === to)
      .map(record => deliver(push, store, record, {
        title: `${from} transferred ${count} ${count === 1 ? 'chore' : 'chores'} to you`, body,
        tag: `transfer/${id}`, date: chore.date,
      })));
    for (const result of results) {
      if (result.status === 'rejected') console.error('Transfer push failed:', result.reason.statusCode ?? result.reason.code ?? 'unknown');
    }
  }

  app.delete('/api/transfers/:id', async (req, res) => {
    const { person } = req.body ?? {};
    if (!people.includes(person)) return res.status(400).json({ error: 'Choose your name first.' });
    const result = await store.chart((records, completions) =>
      cancelTransfer(records, completions, householdToday(), req.params.id, person));
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.sendStatus(204);
  });

  app.put('/api/chores/:date/:id', async (req, res) => {
    const { date, id } = req.params;
    const { done, person } = req.body ?? {};
    if (!isDate(date) || typeof done !== 'boolean' || !people.includes(person) ||
        !(scheduleDay(date).some(chore => chore.id === id) || (id === 'bathroom' &&
          await store.chart(records => scheduleDay(date, assignmentChanges(records)).some(chore => chore.id === id))))) {
      return res.status(400).json({ error: 'Choose a scheduled chore, a person, and a completion state.' });
    }
    if (done) return res.json({ completion: await store.complete(date, id, person) });
    await store.undo(date, id);
    res.json({ completion: null });
  });

  app.get('/api/push/config', (_req, res) => res.json({ publicKey: push?.publicKey ?? null }));
  app.use('/api/push/subscriptions', rateLimit({
    windowMs: 60_000, limit: 15, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many notification requests. Try again in a minute.' },
  }));
  app.post('/api/push/subscriptions', async (req, res) => {
    if (!push) return res.status(503).json({ error: 'Web Push is not configured on the server.' });
    const { person, subscription } = req.body ?? {};
    if (!people.includes(person) || !validSubscription(subscription)) {
      return res.status(400).json({ error: 'This browser’s push subscription is not supported.' });
    }
    const { endpoint, keys: { auth, p256dh } } = subscription;
    const id = randomUUID();
    await store.saveSubscription({ id, person, subscription: { endpoint, keys: { auth, p256dh } } });
    res.status(201).json({ id });
  });
  app.delete('/api/push/subscriptions/:id', async (req, res) => {
    await store.removeSubscription(req.params.id);
    res.sendStatus(204);
  });
  app.post('/api/push/subscriptions/:id/test', async (req, res) => {
    if (!push) return res.status(503).json({ error: 'Web Push is not configured on the server.' });
    const record = await store.subscription(req.params.id);
    if (!record) return res.status(404).json({ error: 'Enable notifications on this device first.' });
    try {
      const sent = await deliver(push, store, record, {
        title: `Hi, ${record.person}! 🐾`, body: 'Your Chore Chart notifications are working.', tag: 'test',
      });
      if (!sent) return res.status(410).json({ error: 'This subscription expired. Turn notifications off and back on.' });
      res.sendStatus(204);
    } catch (error) {
      console.error('Push provider rejected test:', error.statusCode ?? error.code ?? 'unknown');
      res.status(502).json({ error: 'The push provider could not deliver the test. Try again later.' });
    }
  });

  app.use((_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((error, _req, res, _next) => {
    if (error.status === 400 || error.status === 413) {
      return res.status(error.status).json({ error: 'Invalid request body.' });
    }
    console.error('Request failed:', error.code ?? error.name);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });
  return { app, loadDay: async date => (await loadDays(date, 1, householdToday())).days[0].chores };
}

async function main() {
  const timezone = process.env.TZ || 'Asia/Kolkata';
  localClock(new Date(), timezone);
  const push = createPush(process.env);
  if (process.env.DATABASE_URL) console.log('Initializing PostgreSQL before starting the API');
  const store = await createStore({
    databaseUrl: process.env.DATABASE_URL,
    dataFile: fileURLToPath(new URL('../.data/chores.json', import.meta.url)),
  });
  const { app, loadDay } = createApp({
    store, push, timezone, frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173',
    trustProxy: process.env.RENDER === 'true' ? 1 : false,
  });
  const port = process.env.PORT || 3001;
  const server = app.listen(port, () => console.log(`Chore Chart API listening on port ${port}`));
  const scheduler = startReminders({ push, store, timezone, loadDay });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      scheduler?.destroy();
      server.close(() => void store.close());
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('Could not start API:', error.code ?? error.message);
    process.exitCode = 1;
  });
}
