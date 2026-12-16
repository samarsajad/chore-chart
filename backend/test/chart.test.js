import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { addDays, localClock, people, reminders, reminderTimes, scheduleDay, weekStart } from '../src/schedule.js';
import { createApp } from '../src/server.js';
import { createStore } from '../src/store.js';
import { allocatePaybacks, assignmentChanges, cancelTransfer } from '../src/transfers.js';

test('PostgreSQL initialization reports an error if the server never completes the handshake', { timeout: 9_000 }, async t => {
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const databaseUrl = `postgresql://postgres@127.0.0.1:${server.address().port}/postgres`;
  await assert.rejects(createStore({ databaseUrl }), /PostgreSQL initialization failed \(connection timed out\)/);
});

test('fixed weekly splits preserve the four existing rotating chores', () => {
  const start = '2025-01-06';
  const [M, S] = people;
  const fixed = {
    breakfast: [S, M, S, M, S, M, S],
    utensils: [M, S, M, S, M, S, M],
    rice: [S, S, M, M, S, M, S],
    'cat-up': Array(7).fill(S),
    'cat-bed': Array(7).fill(M),
    'big-meal': [S, null, M, null, S, null, null],
    hall: [M, null, S, null, M, null, null],
    kitchen: [M, null, S, null, M, null, null],
    bathroom: [null, M, null, null, null, S, null],
  };
  const rotating = {
    'feed-cat': [S, M, S, M, S, M, S],
    litter: [M, S, M, S, M, S, M],
    bedroom: [M, null, S, null, M, null, null],
    groceries: [null, S, null, M, null, S, null],
  };
  for (let phase = 0; phase < 2; phase++) {
    const week = Array.from({ length: 7 }, (_, i) => scheduleDay(addDays(start, phase * 7 + i)));
    assert.deepEqual(new Set(week.flat().map(chore => chore.id)), new Set(Object.keys({ ...fixed, ...rotating })));
    for (const [id, assignments] of Object.entries({ ...fixed, ...rotating })) {
      const expected = phase && Object.hasOwn(rotating, id)
        ? assignments.map(person => person === null ? null : person === M ? S : M) : assignments;
      assert.deepEqual(week.map(day => day.find(chore => chore.id === id)?.person ?? null), expected, id);
    }
    assert.equal(week.flat().length, 66);
    for (const person of people) assert.equal(week.flat().filter(chore => chore.person === person).length, 33);
  }
  assert.equal(weekStart('2025-01-12'), start);
});

test('calendar uses household timezone; due and evening reminders skip completed chores', () => {
  assert.deepEqual(localClock(new Date('2025-01-05T22:00:00Z'), 'Asia/Kolkata'), { date: '2025-01-06', time: '03:30' });
  const chores = scheduleDay('2025-01-06');
  const breakfast = chores.find(({ id }) => id === 'breakfast');
  assert.match(reminders(chores, '08:00', breakfast.person).body, /breakfast/);
  assert.equal(reminders(chores, '08:00', breakfast.person).tag, 'morning');
  breakfast.completion = { completedBy: breakfast.person };
  assert.doesNotMatch(reminders(chores, '08:00', breakfast.person).body, /breakfast/i);
  assert.doesNotMatch(reminders(chores, '21:00', breakfast.person).body, /breakfast/i);
  assert.match(reminders(chores, '21:00', 'Mufasir').body, /put the cat to bed/i);
  const cleaner = chores.find(({ id }) => id === 'hall').person;
  assert.deepEqual(reminders(chores, '16:00', cleaner).body.split(' · '), ['Clean the hall', 'Clean the kitchen']);
  assert.equal(reminders(chores, '15:00', cleaner).body, 'Clean the bedroom');
  assert.equal(reminders(chores, '16:00', breakfast.person), null);
  const tuesday = scheduleDay('2025-01-07');
  assert.equal(reminders(tuesday, '16:00', 'Mufasir').body, 'Clean the bathroom');
  assert.equal(reminders(tuesday, '16:00', 'Samar'), null);
  tuesday.find(({ id }) => id === 'bathroom').completion = { completedBy: 'Mufasir' };
  assert.equal(reminders(tuesday, '16:00', 'Mufasir'), null);
  for (const time of ['07:00', '07:30', '10:30', '17:00', '19:30']) assert.equal(reminderTimes.has(time), false);
});

test('schedule times and the fixed cat wake-up and bedtime reminders apply to the assignee', () => {
  for (let i = 0; i < 7; i++) {
    const chores = scheduleDay(addDays('2025-01-06', i));
    const find = key => chores.find(({ id }) => id === key);
    const rice = find('rice');
    assert.equal(rice.category, 'cooking');
    assert.equal(rice.time, '19:00');
    assert.ok(reminderTimes.has(rice.time));
    const groceries = find('groceries');
    const recipient = people.find(person => person !== rice.person);
    assert.deepEqual(reminders(chores, rice.time, rice.person).body.split(' · ').sort(),
      [rice.title, ...(groceries?.person === rice.person ? [groceries.title] : [])].sort());
    assert.equal(reminders(chores, rice.time, recipient)?.body ?? null,
      groceries?.person === recipient ? groceries.title : null);
    for (const [id, time] of [
      ['breakfast', '08:00'], ['litter', '22:00'], ['utensils', i < 5 ? '20:30' : '13:00'],
      ...([1, 3, 5].includes(i) ? [['groceries', '19:00']] : []),
    ]) {
      assert.equal(find(id).time, time);
      assert.ok(reminderTimes.has(time));
      assert.ok(reminders(chores, time, find(id).person).body.includes(find(id).title));
    }
    const wakeUp = find('cat-up');
    assert.equal(wakeUp.time, '09:00');
    assert.ok(reminderTimes.has(wakeUp.time));
    assert.equal(wakeUp.person, 'Samar');
    assert.equal(find('cat-bed').person, 'Mufasir');
    assert.equal(find('cat-bed').time, '22:00');
    assert.match(reminders(chores, '22:00', 'Mufasir').body, /Put the cat to bed/);
    assert.match(reminders(chores, '09:00', wakeUp.person).body, /Take the cat out of bed/);
    assert.ok(!reminders(chores, '09:00', 'Mufasir')?.body.includes(wakeUp.title));
    for (const time of ['08:00', '21:00']) {
      assert.ok(reminders(chores, time, wakeUp.person).body.includes(wakeUp.title));
      assert.ok(!reminders(chores, time, 'Mufasir').body.includes(wakeUp.title));
    }
    wakeUp.completion = { completedBy: wakeUp.person };
    assert.ok(!reminders(chores, '09:00', wakeUp.person)?.body.includes(wakeUp.title));
    for (const time of ['08:00', '21:00']) assert.ok(!reminders(chores, time, wakeUp.person).body.includes(wakeUp.title));
  }
});

test('CORS allows configured origins with whitespace, casing, or trailing slashes', async t => {
  const store = await createStore({});
  const { app } = createApp({
    store, timezone: 'Asia/Kolkata',
    frontendOrigin: ' , HTTPS://CHORE-CHART-TAWNY.VERCEL.APP/// , http://localhost:5173/ , ',
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/week`;
  for (const origin of ['https://chore-chart-tawny.vercel.app', 'http://localhost:5173']) {
    const response = await fetch(url, { headers: { Origin: origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
  }
  const response = await fetch(url, { headers: { Origin: 'https://chore-chart-tawny.vercel.app.example.com' } });
  assert.equal(response.headers.get('access-control-allow-origin'), null);
});

test('HTTP schedule, complete/undo, and per-device subscription/test delivery', async t => {
  const store = await createStore({});
  const sent = [];
  const push = { publicKey: 'public-key', send: async (...args) => sent.push(args) };
  const { app } = createApp({ store, push, timezone: 'Asia/Kolkata', frontendOrigin: 'http://localhost:5173' });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const call = (path, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const getWeek = async () => (await call('/week?date=2025-01-06')).json();
  const week = await getWeek();
  assert.equal(week.days.length, 7);
  const path = '/chores/2025-01-06/breakfast';
  const { completion } = await (await call(path, 'PUT', { done: true, person: people[1] })).json();
  assert.equal(completion.completedBy, people[1]);
  assert.ok(Number.isFinite(Date.parse(completion.completedAt)));
  assert.deepEqual((await getWeek()).days[0].chores.find(({ id }) => id === 'breakfast').completion, completion);
  assert.equal((await call(path.replace('breakfast', 'groceries'), 'PUT', { done: true, person: people[0] })).status, 400);
  const hall = '/chores/2025-01-06/hall';
  assert.equal((await call(hall, 'PUT', { done: true, person: people[0] })).status, 200);
  assert.equal((await call(hall + '-evening', 'PUT', { done: true, person: people[0] })).status, 400);
  assert.equal((await call(hall.replace('01-06', '01-07'), 'PUT', { done: true, person: people[0] })).status, 400);
  const [{ chores }] = (await getWeek()).days;
  assert.equal(chores.find(({ id }) => id === 'hall').completion.completedBy, people[0]);
  assert.equal(chores.find(({ id }) => id === 'kitchen').completion, null);
  const bathroom = '/chores/2025-01-07/bathroom';
  assert.equal((await call(bathroom, 'PUT', { done: true, person: people[0] })).status, 200);
  assert.equal((await getWeek()).days[1].chores.find(({ id }) => id === 'bathroom').completion.completedBy, people[0]);
  assert.equal((await call(bathroom, 'PUT', { done: false, person: people[0] })).status, 200);
  assert.equal((await getWeek()).days[1].chores.find(({ id }) => id === 'bathroom').completion, null);
  assert.equal((await call('/week?date=2025-02-30')).status, 400);
  assert.equal((await call(path, 'PUT', { done: false, person: people[0] })).status, 200);
  assert.equal((await getWeek()).days[0].chores.find(({ id }) => id === 'breakfast').completion, null);
  const wakeUp = '/chores/2025-01-06/cat-up';
  const readWakeUp = async () => (await getWeek()).days[0].chores.filter(({ id }) => id === 'cat-up');
  const first = await (await call(wakeUp, 'PUT', { done: true, person: people[1] })).json();
  assert.equal(first.completion.completedBy, people[1]);
  const second = await (await call(wakeUp, 'PUT', { done: true, person: people[0] })).json();
  assert.deepEqual(second, first);
  const wakeUpChores = await readWakeUp();
  assert.equal(wakeUpChores.length, 1);
  assert.equal(wakeUpChores[0].person, 'Samar');
  assert.deepEqual(wakeUpChores[0].completion, first.completion);
  assert.equal((await call(wakeUp, 'PUT', { done: false, person: people[0] })).status, 200);
  assert.equal((await readWakeUp())[0].completion, null);

  assert.equal((await (await call('/push/config')).json()).publicKey, 'public-key');
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/demo',
    keys: { auth: 'a'.repeat(22), p256dh: 'a'.repeat(87) },
  };
  const setup = await call('/push/subscriptions', 'POST', { person: people[0], subscription });
  assert.equal(setup.status, 201);
  const { id } = await setup.json();
  assert.equal((await call(`/push/subscriptions/${id}/test`, 'POST')).status, 204);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][0], subscription);
  assert.match(sent[0][1].title, /Mufasir/);
  assert.equal((await call(`/push/subscriptions/${id}`, 'DELETE')).status, 204);
  assert.equal((await call(`/push/subscriptions/${id}/test`, 'POST')).status, 404);
});

test('transfers persist, reassign reminders, allocate unique paybacks and can be cancelled before completion', { timeout: 10_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'chore-chart-'));
  const config = { dataFile: join(dir, 'chart.json'), databaseUrl: process.env.TEST_DATABASE_URL };
  const store = await createStore(config);
  t.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }); });
  const sent = [];
  let delivered;
  const notification = new Promise(resolve => { delivered = resolve; });
  const push = { send: async (subscription, message) => { sent.push({ subscription, message }); delivered(); } };
  const timezone = 'Asia/Kolkata';
  const { app, loadDay } = createApp({ store, push, timezone, frontendOrigin: 'http://localhost:5173' });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const call = (path, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const today = localClock(new Date(), timezone).date;
  const [{ person: giver }] = scheduleDay(today);
  const receiver = people.find(person => person !== giver);
  const chores = scheduleDay(today).filter(chore =>
    chore.person === giver && !['cat-up', 'cat-bed', 'rice'].includes(chore.id)).slice(0, 2);
  for (const person of people) {
    await store.saveSubscription({ id: person, person, subscription: { endpoint: `https://example.org/${person}` } });
  }
  const submit = (chores, person = giver) => call('/transfers', 'POST', { person, chores, reason: 'Tired' });
  const complete = ({ date, id }, person, done = true) => call(`/chores/${date}/${id}`, 'PUT', { done, person });
  assert.equal((await submit(chores, receiver)).status, 409);
  assert.equal((await submit([{ ...chores[0], date: addDays(today, -1) }])).status, 400);
  await complete(chores[0], giver);
  assert.equal((await submit(chores)).status, 409);
  assert.equal((await (await call('/week')).json()).transfers.length, 0);
  await complete(chores[0], giver, false);
  const response = await submit(chores);
  assert.equal(response.status, 201);
  const { transfers: [first, second] } = await response.json();
  await notification;
  assert.equal(sent.length, 1);
  assert.match(sent[0].subscription.endpoint, new RegExp(receiver + '$'));
  assert.match(sent[0].message.title, /transferred 2 chores/);
  assert.notDeepEqual(first.payback, second.payback);
  for (const transfer of [first, second]) {
    assert.equal(transfer.chore.id, transfer.payback.id);
    assert.ok(transfer.payback.date > today && transfer.payback.date <= addDays(today, 14));
  }
  const moved = (await loadDay(today)).find(chore => chore.id === first.chore.id);
  assert.equal(moved.person, receiver);
  assert.deepEqual(moved.assignment, { kind: 'transfer', from: giver });
  assert.match(reminders([moved], moved.time, receiver).body, new RegExp(moved.title));
  assert.equal(reminders([moved], moved.time, giver), null);
  assert.equal((await loadDay(first.payback.date)).find(chore => chore.id === first.payback.id).person, giver);
  assert.equal((await submit([first.chore], receiver)).status, 409);
  assert.equal((await submit([first.payback])).status, 409);

  const reopened = await createStore(config);
  try {
    assert.deepEqual(await reopened.chart(records => records), [first, second]);
  } finally {
    await reopened.close();
  }
  const cancel = (id, person = giver) => call(`/transfers/${id}`, 'DELETE', { person });
  assert.equal((await cancel(first.id, receiver)).status, 404);
  await complete(first.payback, giver);
  const paybackDone = await cancel(first.id);
  assert.equal(paybackDone.status, 409);
  assert.match((await paybackDone.json()).error, /already done the payback/);
  assert.match((await (await call('/week')).json()).transfers.find(record => record.id === first.id).takeBackBlocked, /already done the payback/);
  await complete(first.payback, giver, false);
  assert.equal((await cancel(first.id)).status, 204);
  assert.equal((await loadDay(today)).find(chore => chore.id === first.chore.id).person, giver);
  assert.equal((await loadDay(first.payback.date)).find(chore => chore.id === first.payback.id).person, receiver);
  assert.equal((await loadDay(today)).find(chore => chore.id === second.chore.id).person, receiver);
  assert.equal((await loadDay(second.payback.date)).find(chore => chore.id === second.payback.id).person, giver);
  await complete(second.chore, receiver);
  const choreDone = await cancel(second.id);
  assert.equal(choreDone.status, 409);
  assert.match((await choreDone.json()).error, /chore is already done/);
  const { transfers } = await (await call('/week')).json();
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0].canCancel, false);

  const rice = scheduleDay(today).find(chore => chore.id === 'rice');
  const riceReceiver = people.find(person => person !== rice.person);
  const movedRice = await submit([rice], rice.person);
  assert.equal(movedRice.status, 201);
  const { transfers: [riceTransfer] } = await movedRice.json();
  assert.equal(riceTransfer.payback.id, 'rice');
  assert.equal((await loadDay(today)).find(chore => chore.id === 'rice').person, riceReceiver);
  assert.equal((await cancel(riceTransfer.id, rice.person)).status, 204);
  assert.equal((await loadDay(today)).find(chore => chore.id === 'rice').person, rice.person);
  assert.equal((await loadDay(riceTransfer.payback.date)).find(chore => chore.id === 'rice').person, riceReceiver);

  const oldThursday = '2025-01-09';
  const oldBathroom = { date: oldThursday, id: 'bathroom', title: 'Clean the bathroom' };
  assert.equal((await complete(oldBathroom, giver)).status, 400);
  await store.chart(records => {
    records.push({ id: 'legacy', from: giver, to: receiver, chore: oldBathroom, payback: null, reason: '' });
  });
  assert.equal((await loadDay(oldThursday)).find(chore => chore.id === 'bathroom').person, receiver);
  assert.equal((await complete(oldBathroom, receiver)).status, 200);
  assert.equal((await cancel('legacy')).status, 409);
  assert.equal((await complete(oldBathroom, receiver, false)).status, 200);
  assert.equal((await cancel('legacy')).status, 204);
  assert.equal((await loadDay(oldThursday)).some(chore => chore.id === 'bathroom'), false);
});

test('taking back a chore without an allocated payback clears its pending balance without moving another chore', async () => {
  const today = '2025-01-06';
  const chore = scheduleDay(today).find(chore => chore.id === 'hall');
  const records = [{ id: 'pending', from: 'Mufasir', to: 'Samar', chore, payback: null }];
  assert.equal(assignmentChanges(records).get(`${today}/hall`).person, 'Samar');
  assert.deepEqual(await cancelTransfer(records, async () => [], today, 'pending', 'Mufasir'), {});
  assert.equal(records.length, 0);
  assert.equal(assignmentChanges(records).size, 0);
});

test('paybacks prefer matching category before earliest available and retry outstanding balances', async () => {
  const today = '2025-01-06';
  const chore = scheduleDay(today).find(chore => chore.id === 'hall');
  const record = { from: 'Mufasir', to: 'Samar', chore, payback: null };
  const future = (start, end) => {
    const chores = [];
    for (let date = start; date <= end; date = addDays(date, 1)) chores.push(...scheduleDay(date));
    return chores.filter(item => item.person === record.to);
  };
  await allocatePaybacks([record], async (start, end) => future(start, end), today);
  assert.equal(record.payback, null);
  const tomorrow = addDays(today, 1);
  const eligible = future(addDays(tomorrow, 1), addDays(tomorrow, 14));
  const categoryMatch = eligible.find(item => item.category === 'cleaning' && item.id !== chore.id);
  await allocatePaybacks([record], async () => eligible.filter(item => item.id === chore.id), tomorrow);
  assert.equal(record.payback.id, categoryMatch.id);
  assert.equal(record.payback.date, categoryMatch.date);
  record.payback = null;
  await allocatePaybacks([record], async () => eligible.filter(item => item.category === 'cleaning'), tomorrow);
  const fallback = eligible.find(item => item.category !== 'cleaning');
  assert.equal(record.payback.id, fallback.id);
  assert.equal(record.payback.date, fallback.date);
});
