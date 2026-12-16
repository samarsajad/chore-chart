self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  const message = event.data?.json() ?? {};
  event.waitUntil(self.registration.showNotification(message.title ?? 'Chore Chart', {
    body: message.body ?? 'See what’s on your chart today.',
    tag: message.tag,
    icon: '/icon-192.png',
    data: { date: message.date },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL('/', self.location.origin);
  if (event.notification.data?.date) target.searchParams.set('date', event.notification.data.date);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => new URL(client.url).origin === target.origin);
    if (existing) {
      if (existing.url !== target.href) await existing.navigate(target.href);
      return existing.focus();
    }
    return self.clients.openWindow(target.href);
  })());
});
