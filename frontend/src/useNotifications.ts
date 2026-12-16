import { useEffect, useState } from 'react';
import { api, localDateTime, type Person, type Week } from './chart';

type Device = { person: Person; id?: string };
const key = 'chore-chart-notifications';
const register = () => navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready);
const message = (error: unknown) => error instanceof Error ? error.message : 'Notifications could not be enabled.';

function readDevice(): Device | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}

async function notify(title: string, options: NotificationOptions) {
  if ('serviceWorker' in navigator) {
    try {
      const worker = await register();
      return await worker.showNotification(title, { ...options, icon: '/icon-192.png' });
    } catch { /* Some desktop browsers support only the page notification fallback. */ }
  }
  new Notification(title, { ...options, icon: '/icon-192.png' });
}

function decodeKey(key: string) {
  const padded = key.padEnd(Math.ceil(key.length / 4) * 4, '=').replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}

export function useNotifications(person: Person | null, week: Week | null) {
  const [device, setDevice] = useState(readDevice);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [permission, setPermission] = useState(() => 'Notification' in window ? Notification.permission : 'denied');
  const active = device !== null && device.person === person && (!device.id || permission === 'granted');
  const supported = 'Notification' in window && window.isSecureContext;

  useEffect(() => {
    if ('serviceWorker' in navigator && (import.meta.env.PROD || device)) void register().catch(() => {});
  }, [device]);

  useEffect(() => {
    if (!active || !device || device.id || !week) return;
    const check = () => {
      const { date, time } = localDateTime(week.timezone);
      const chores = week.days.find(day => day.date === date)?.chores.filter(
        chore => chore.person === device.person || chore.person === 'Both',
      ) ?? [];
      const titles = chores.filter(chore => !chore.completion &&
        (time === '08:00' || time === '21:00' || chore.time === time),
      ).map(chore => chore.title);
      const tag = `${date}/${time}`;
      const reminderKey = `chore-chart-reminders/${device.person}`;
      const shown = (localStorage.getItem(reminderKey) ?? '').split(',');
      if (!titles.length || shown.includes(tag)) return;
      localStorage.setItem(reminderKey, [...shown.filter(item => item.startsWith(date)), tag].join(','));
      const body = titles.join(' · ');
      const title = time === '08:00' ? `Good morning, ${device.person}!`
        : time === '21:00' ? `Still on today’s chart, ${device.person}` : `Chore time, ${device.person}`;
      setNote(`Reminder: ${body}`);
      if (permission === 'granted') void notify(title, { body, tag }).catch(() => {});
    };
    check();
    const interval = window.setInterval(check, 15_000);
    return () => window.clearInterval(interval);
  }, [active, device, permission, week]);

  function save(next: Device | null) {
    if (next) localStorage.setItem(key, JSON.stringify(next));
    else localStorage.removeItem(key);
    setDevice(next);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNote('');
    setError('');
    try { await action(); } catch (error) { setError(message(error)); }
    finally { setBusy(false); }
  }

  function enable() {
    return run(async () => {
      if (!person) throw new Error('Choose your name first.');
      const nextPermission = supported ? await Notification.requestPermission() : 'denied';
      setPermission(nextPermission);
      const foreground = async (reason: string) => {
        if (device?.id) await api(`/push/subscriptions/${device.id}`, { method: 'DELETE' });
        save({ person });
        setNote(`Reminders are on while this page is open. ${reason}`);
      };
      if (nextPermission !== 'granted') {
        return foreground('For system alerts, allow notifications in site settings. On iPhone, add the app to your Home Screen first.');
      }
      const { publicKey } = await api<{ publicKey: string | null }>('/push/config').catch(() => ({ publicKey: null }));
      if (publicKey && 'serviceWorker' in navigator && 'PushManager' in window) {
        const worker = await register();
        const prior = await worker.pushManager.getSubscription();
        const expected = decodeKey(publicKey);
        const existingKey = prior?.options.applicationServerKey;
        const sameKey = existingKey && new Uint8Array(existingKey).length === expected.length &&
          new Uint8Array(existingKey).every((byte, index) => byte === expected[index]);
        if (prior && !sameKey) await prior.unsubscribe();
        const subscription = prior && sameKey ? prior : await worker.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: expected,
        }).catch(() => null);
        if (!subscription) return foreground('This browser could not subscribe to background push.');
        const { id } = await api<{ id: string }>('/push/subscriptions', {
          method: 'POST', body: JSON.stringify({ person, subscription: subscription.toJSON() }),
        });
        save({ person, id });
        setNote(`Reminders are on for ${person} on this device.`);
      } else {
        await foreground('Background push is not available.');
      }
    });
  }

  function disable() {
    return run(async () => {
      if (device?.id) {
        const worker = await navigator.serviceWorker.getRegistration('/');
        await (await worker?.pushManager.getSubscription())?.unsubscribe();
        await api(`/push/subscriptions/${device.id}`, { method: 'DELETE' });
      }
      save(null);
      setNote('Reminders are off on this device.');
    });
  }

  function test() {
    return run(async () => {
      if (!active || !device) throw new Error('Enable reminders first.');
      if (device.id) await api(`/push/subscriptions/${device.id}/test`, { method: 'POST' });
      else if (permission === 'granted') {
        await notify(`Hi, ${person}! 🐾`, { body: 'Your Chore Chart notifications are working.', tag: 'test' });
      } else {
        setNote('Test reminder: in-app alerts are working.');
        return;
      }
      setNote('Test notification sent.');
    });
  }

  return { active, device, busy, note, error, enable, disable, test };
}
