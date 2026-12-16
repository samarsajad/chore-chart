import cron from 'node-cron';
import webPush from 'web-push';
import { localClock, people, reminders, reminderTimes } from './schedule.js';

const allowedProviders = new Set([
  'fcm.googleapis.com', 'updates.push.services.mozilla.com',
  'push.services.mozilla.com', 'web.push.apple.com',
]);

export function validSubscription(subscription) {
  if (typeof subscription?.endpoint !== 'string' || subscription.endpoint.length > 2048) return false;
  let url;
  try {
    url = new URL(subscription.endpoint);
  } catch {
    return false;
  }
  const { auth, p256dh } = subscription.keys ?? {};
  return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
    !url.hash && allowedProviders.has(url.hostname) && url.pathname !== '/' &&
    /^[A-Za-z0-9_-]{22}$/.test(auth) && /^[A-Za-z0-9_-]{87}$/.test(p256dh);
}

export function createPush(env) {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = env;
  if (!VAPID_PUBLIC_KEY && !VAPID_PRIVATE_KEY && !VAPID_SUBJECT) return null;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) {
    throw new Error('Set all three VAPID variables, or leave all three unset.');
  }
  webPush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  return {
    publicKey: VAPID_PUBLIC_KEY,
    send: (subscription, message) => webPush.sendNotification(subscription, JSON.stringify(message), {
      TTL: 900, timeout: 8_000,
    }),
  };
}

export async function deliver(push, store, record, message) {
  try {
    await push.send(record.subscription, message);
    return true;
  } catch (error) {
    if ([404, 410].includes(error.statusCode)) {
      await store.removeSubscription(record.id);
      return false;
    }
    throw error;
  }
}

export function startReminders({ push, store, timezone, loadDay }) {
  if (!push) return;
  return cron.schedule('* * * * *', async () => {
    const { date, time } = localClock(new Date(), timezone);
    if (!reminderTimes.has(time)) return;
    const chores = await loadDay(date);
    const messages = new Map(people.map(person => [person, reminders(chores, time, person)]));
    if (![...messages.values()].some(Boolean)) return;
    const results = await Promise.allSettled((await store.subscriptions()).map(record => {
      const message = messages.get(record.person);
      return message && deliver(push, store, record, { ...message, tag: `${date}/${message.tag}`, date });
    }));
    for (const result of results) {
      if (result.status === 'rejected') console.error('Reminder delivery failed:', result.reason.statusCode ?? result.reason.code ?? 'unknown');
    }
  }, { timezone, noOverlap: true });
}
