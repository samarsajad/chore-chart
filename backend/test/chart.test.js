import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { addDays, localClock, people, reminders, reminderTimes, scheduleDay, weekStart } from '../src/schedule.js';
import { createApp } from '../src/server.js';
import { createStore } from '../src/store.js';

test('weekly menu, daily rotation and two-week balance', () => {
  const start = '2025-01-06';
  const week = Array.from({ length: 7 }, (_, i) => scheduleDay(addDays(start, i)));
  const counts = new Map();
  const totals = Array.from({ length: 2 }, () => Object.fromEntries(people.map(person => [person, 0])));
  const cleaners = [];
  for (const [i, chores] of week.entries()) {
    const rooms = chores.filter(chore => /^(hall|kitchen|bedroom)(-|$)/.test(chore.id));
    if ([0, 2, 4].includes(i)) {
      assert.deepEqual(rooms.map(chore => chore.id).sort(), ['bedroom', 'hall', 'kitchen']);
      assert.equal(new Set(rooms.map(chore => chore.person)).size, 1);
      cleaners.push(rooms[0].person);
    } else {
      assert.equal(rooms.length, 0);
    }
    const bathroom = chores.find(({ id }) => id === 'bathroom');
    const market = chores.find(({ id }) => id === 'groceries');
    if (market) {
      assert.ok(bathroom);
      assert.notEqual(bathroom.person, market.person);
    } else {
      assert.equal(bathroom, undefined);
    }
    for (const chore of chores) {
      const next = scheduleDay(addDays(start, i + 7)).find(({ id }) => id === chore.id);
      assert.ok(next);
      counts.set(chore.id, (counts.get(chore.id) ?? 0) + 1);
      assert.notEqual(chore.person, next.person);
      totals[0][chore.person]++;
      totals[1][next.person]++;
    }
    if (i < 6) {
      const next = week[i + 1].find(({ id }) => id === 'breakfast');
      assert.notEqual(chores.find(({ id }) => id === 'breakfast').person, next.person);
    }
  }
  assert.deepEqual(Object.fromEntries(counts), {
    breakfast: 7, 'feed-cat': 7, litter: 7, utensils: 7, 'cat-bed': 7, 'cat-up': 7,
    'big-meal': 3, groceries: 3,
    hall: 3, kitchen: 3, bedroom: 3, bathroom: 3,
  });
  assert.deepEqual(week.flatMap((chores, day) => chores.some(({ id }) => id === 'big-meal') ? [day] : []), [0, 2, 4]);
  assert.deepEqual(week.flatMap((chores, day) => chores.some(({ id }) => id === 'groceries') ? [day] : []), [1, 3, 5]);
  assert.deepEqual(cleaners, ['Mufasir', 'Samar', 'Mufasir']);
  assert.deepEqual(totals, [{ Mufasir: 31, Samar: 29 }, { Mufasir: 29, Samar: 31 }]);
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
  assert.match(reminders(chores, '21:00', breakfast.person).body, /put the cat to bed/i);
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

test('schedule times and the rotating cat wake-up reminder apply to the assignee', () => {
  for (let i = 0; i < 7; i++) {
    const chores = scheduleDay(addDays('2025-01-06', i));
    const find = key => chores.find(({ id }) => id === key);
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
    assert.equal(wakeUp.person, find('utensils').person);
    assert.equal(wakeUp.person, find('litter').person);
    const feeder = find('feed-cat').person;
    assert.notEqual(wakeUp.person, feeder);
    assert.equal(reminders(chores, '09:00', wakeUp.person).body, wakeUp.title);
    assert.equal(reminders(chores, '09:00', feeder).body, 'Feed the cat');
    for (const time of ['08:00', '21:00']) {
      assert.ok(reminders(chores, time, wakeUp.person).body.includes(wakeUp.title));
      assert.ok(!reminders(chores, time, feeder).body.includes(wakeUp.title));
    }
    wakeUp.completion = { completedBy: wakeUp.person };
    assert.equal(reminders(chores, '09:00', wakeUp.person), null);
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
  assert.equal(wakeUpChores[0].person, 'Mufasir');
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
