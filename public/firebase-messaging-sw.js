// Firebase Cloud Messaging service worker.
// Handles push notifications when the app is not in the foreground.
// This file must stay at the root of the served origin (public/).
// The Firebase config below must match src/environment/environment.ts.

// Opens the page a clicked notification is about. Registered before Firebase loads, because
// Firebase's own click handler would only focus an open tab and then stop other handlers.
self.addEventListener('notificationclick', (event) => {
  event.stopImmediatePropagation();
  event.notification.close();

  const link = event.notification.data?.FCM_MSG?.data?.deepLink ?? '/user/notifications';
  let url = new URL(link, self.location.origin);
  if (url.origin !== self.location.origin) url = new URL('/user/notifications', self.location.origin);

  event.waitUntil(
    (async () => {
      const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (!open) return clients.openWindow(url.href);
      // This worker doesn't control the page, so it can't navigate it; FcmService does.
      open.postMessage({ type: 'fintrackr-open-link', link: url.pathname + url.search });
      return open.focus();
    })(),
  );
});

importScripts('https://www.gstatic.com/firebasejs/12.0.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.0.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyCc1c8a34rzJsoYc84vuSY9E9Ko8I36Moo',
  authDomain: 'fintrackr-e7734.firebaseapp.com',
  projectId: 'fintrackr-e7734',
  storageBucket: 'fintrackr-e7734.firebasestorage.app',
  messagingSenderId: '300103064560',
  appId: '1:300103064560:web:f0112747f57677f5d99b35',
});

// Firebase shows each push itself. Calling showNotification here too would show it twice.
firebase.messaging();
