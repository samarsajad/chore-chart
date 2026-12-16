export const people = ['Mufasir', 'Samar'];

const weekendUtensilsTime = '13:00';
const [mufasir, samar] = people;
const breakfastAssignees = [samar, mufasir, samar, mufasir, samar, mufasir, samar];
const daily = [
  ['breakfast', 'Make breakfast', '08:00', 'cooking', breakfastAssignees],
  ['utensils', 'Wash utensils', '20:30', 'cleaning', breakfastAssignees.map(person => person === samar ? mufasir : samar)],
  ['feed-cat', 'Feed the cat', '09:00', 'cat'],
  ['litter', 'Clean the litter box', '22:00', 'cat'],
  ['cat-bed', 'Put the cat to bed', '22:00', 'cat', Array(7).fill(mufasir)],
  ['cat-up', 'Take the cat out of bed', '09:00', 'cat', Array(7).fill(samar)],
  ['rice', 'Cook rice', '19:00', 'cooking', [samar, samar, mufasir, mufasir, samar, mufasir, samar]],
];

const cleaningDays = [0, 2, 4];
const roomAssignees = [mufasir, samar, mufasir];
const marketDays = [1, 3, 5];
const marketAssignees = [1, 0, 1];
const bathroom = ['bathroom', 'Clean the bathroom', '16:00', 'cleaning'];
const extras = [
  { days: cleaningDays, fixed: roomAssignees, chore: ['hall', 'Clean the hall', '16:00', 'cleaning'] },
  { days: cleaningDays, fixed: roomAssignees, chore: ['kitchen', 'Clean the kitchen', '16:00', 'cleaning'] },
  { days: cleaningDays, assignees: [0, 1, 0], chore: ['bedroom', 'Clean the bedroom', '15:00', 'cleaning'] },
  { days: cleaningDays, fixed: [samar, mufasir, samar], chore: ['big-meal', 'Cook a big meal', '18:30', 'cooking'] },
  { days: marketDays, assignees: marketAssignees, chore: ['groceries', 'Buy groceries from the market', '19:00', 'shopping'] },
  { days: [1, 5], fixed: [mufasir, samar], chore: bathroom },
];
export const reminderTimes = new Set(['08:00', '21:00', weekendUtensilsTime,
  ...daily.map(chore => chore[2]), ...extras.map(({ chore }) => chore[2])]);
const dayMs = 86_400_000;
const epoch = Date.parse('2025-01-06T00:00:00Z');
const mod = (number, divisor) => ((number % divisor) + divisor) % divisor;

export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

export function addDays(date, days) {
  return new Date(Date.parse(date + 'T00:00:00Z') + dayMs * days).toISOString().slice(0, 10);
}

export function localClock(now, timezone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function scheduleDay(date, changes) {
  const days = (Date.parse(date + 'T00:00:00Z') - epoch) / dayMs;
  const weekday = mod(days, 7);
  const phase = mod(Math.floor(days / 7), 2);
  const build = ([id, title, time, category], person) => ({
    id, title, time: id === 'utensils' && weekday >= 5 ? weekendUtensilsTime : time, category, date, person,
  });
  const scheduled = daily.map((chore, index) =>
    build(chore, chore[4]?.[weekday] ?? people[mod(index + weekday + phase + 1, 2)]));
  for (const { days, fixed, assignees, chore } of extras) {
    const slot = days.indexOf(weekday);
    if (slot !== -1) scheduled.push(build(chore, fixed?.[slot] ?? people[mod(assignees[slot] + phase, 2)]));
  }
  if (weekday === 3 && changes?.has(`${date}/bathroom`)) scheduled.push(build(bathroom, people[phase === 0 ? 1 : 0]));
  if (changes) {
    for (const chore of scheduled) Object.assign(chore, changes.get(`${date}/${chore.id}`));
  }
  return scheduled.sort((a, b) => a.time.localeCompare(b.time));
}

export function choreCategory(id) {
  return (daily.find(chore => chore[0] === id) ?? extras.find(({ chore }) => chore[0] === id)?.chore)?.[3];
}

export function weekStart(date) {
  const days = (Date.parse(date + 'T00:00:00Z') - epoch) / dayMs;
  return addDays(date, -mod(days, 7));
}

export function reminders(chores, time, person) {
  const remaining = chores.filter(chore => !chore.completion && chore.person === person);
  const list = items => items.map(({ title }) => title).join(' · ');
  if (time === '08:00' && remaining.length) {
    return { title: `Good morning, ${person}!`, body: list(remaining), tag: 'morning' };
  }
  if (time === '21:00') {
    return remaining.length
      ? { title: `Still on today’s chart, ${person}`, body: list(remaining), tag: 'evening' }
      : null;
  }
  const due = remaining.filter(chore => chore.time === time);
  return due.length ? { title: `Chore time, ${person}`, body: list(due), tag: time } : null;
}
