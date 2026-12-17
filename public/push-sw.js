/*
 * Push-notification service worker (Firebase Cloud Messaging).
 *
 * Registered by /js/push.js on its own scope (/push-scope/), separate from the
 * streaming worker at /. The Firebase web-app values arrive in the query
 * string, so this file holds no configuration. Notifications sent while no
 * tab is focused are shown by the Firebase SDK; pressing one opens the room
 * link the server put in the message. An invite's "Coming" / "Can't come"
 * buttons answer it right away (signed in with the site's cookie).
 */
// Before the Firebase SDK's own listener, which would open the room.
self.addEventListener('notificationclick', function (event) {
  if (event.action !== 'coming' && event.action !== 'declined') return
  event.stopImmediatePropagation()
  event.notification.close()
  var message = (event.notification.data || {}).FCM_MSG || {}
  var data = message.data || {}
  event.waitUntil(
    fetch('/api/rooms/' + encodeURIComponent(data.slug) + '/rsvp', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'X-WP-Web': '1' },
      body: JSON.stringify({ answer: event.action }),
    })
      .then(function (res) {
        if (!res.ok) throw new Error(String(res.status))
      })
      // Signed out or offline: open the room, the answer buttons are there too.
      .catch(function () {
        return self.clients.openWindow('/room/' + encodeURIComponent(data.slug))
      })
  )
})

importScripts(
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js'
)

var params = new URL(self.location.href).searchParams
firebase.initializeApp({
  apiKey: params.get('apiKey'),
  appId: params.get('appId'),
  projectId: params.get('projectId'),
  messagingSenderId: params.get('messagingSenderId'),
})
firebase.messaging()
