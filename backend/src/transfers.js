import { randomUUID } from 'node:crypto';
import { addDays, isDate, people, scheduleDay } from './schedule.js';

const key = ({ date, id }) => `${date}/${id}`;
const instance = ({ date, id, title }) => ({ date, id, title });

export function assignmentChanges(records) {
  const changes = new Map();
  for (const { from, to, chore, payback } of records) {
    changes.set(key(chore), { person: to, assignment: { kind: 'transfer', from } });
    if (payback) changes.set(key(payback), { person: from, assignment: { kind: 'payback', from: to } });
  }
  return changes;
}

export async function allocatePaybacks(records, completions, today) {
  const occupied = assignmentChanges(records);
  const tomorrow = addDays(today, 1);
  for (const record of records) {
    if (record.payback) continue;
    const start = tomorrow > record.chore.date ? tomorrow : addDays(record.chore.date, 1);
    const end = addDays(start, 13);
    const completed = new Set((await completions(start, end)).map(key));
    const category = scheduleDay(record.chore.date).find(chore => chore.id === record.chore.id).category;
    const choices = [];
    for (let date = start; date <= end; date = addDays(date, 1)) {
      choices.push(...scheduleDay(date).filter(chore =>
        chore.person === record.to && !occupied.has(key(chore)) && !completed.has(key(chore))));
    }
    const choice = choices.find(chore => chore.id === record.chore.id)
      ?? choices.find(chore => chore.category === category) ?? choices[0];
    if (choice) {
      record.payback = instance(choice);
      occupied.set(key(choice), true);
    }
  }
}

export async function createTransfers(records, completions, today, { person, chores, reason = '' }) {
  if (!people.includes(person) || !Array.isArray(chores) || !chores.length || chores.length > 50 ||
      chores.some(chore => !isDate(chore?.date) || chore.date < today || chore.date > '9999-12-10' ||
        typeof chore.id !== 'string') ||
      new Set(chores.map(key)).size !== chores.length || typeof reason !== 'string' || reason.length > 120) {
    return { status: 400, error: 'Choose up to 50 distinct chores for today or later, and a reason of up to 120 characters.' };
  }
  const dates = chores.map(chore => chore.date).sort();
  const completed = new Set((await completions(dates[0], dates.at(-1))).map(key));
  const occupied = assignmentChanges(records);
  const selected = chores.map(({ date, id }) => scheduleDay(date).find(chore => chore.id === id));
  if (selected.some(chore => chore?.person !== person || completed.has(key(chore)) || occupied.has(key(chore)))) {
    return { status: 409, error: 'Only your own unfinished chores that haven’t already been moved can be transferred.' };
  }
  const to = people.find(name => name !== person);
  const created = selected.map(chore => ({
    id: randomUUID(), from: person, to, chore: instance(chore), payback: null, reason: reason.trim(),
  }));
  records.push(...created);
  await allocatePaybacks(records, completions, today);
  return { created };
}

export async function cancelTransfer(records, completions, today, id, person) {
  const index = records.findIndex(record => record.id === id && record.from === person);
  if (index === -1) return { status: 404, error: 'Transfer not found for the selected person.' };
  const { chore, payback } = records[index];
  const completed = new Set((await completions(chore.date, payback?.date ?? chore.date)).map(key));
  const error = takeBackBlock({ chore, payback }, completed);
  if (error) return { status: 409, error };
  records.splice(index, 1);
  await allocatePaybacks(records, completions, today);
  return {};
}

function takeBackBlock({ chore, payback }, completed) {
  if (completed.has(key(chore))) return 'This chore is already done.';
  if (payback && completed.has(key(payback))) return 'You’ve already done the payback for this one.';
  return null;
}

export async function transferLog(records, completions) {
  if (!records.length) return [];
  const dates = records.flatMap(({ chore, payback }) => payback ? [chore.date, payback.date] : [chore.date]).sort();
  const completed = new Set((await completions(dates[0], dates.at(-1))).map(key));
  return records.toReversed().map(record => {
    const takeBackBlocked = takeBackBlock(record, completed);
    return { ...record, canCancel: !takeBackBlocked, takeBackBlocked };
  });
}
