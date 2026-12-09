/*
 * Push-notification service worker (Firebase Cloud Messaging).
 *
 * Registered by /js/push.js on its own scope (/push-scope/), separate from the
 * streaming worker at /. The Firebase web-app values arrive in the query
 * string, so this file holds no configuration. Notifications sent while no
 * tab is focused are shown by the Firebase SDK; pressing one opens the room
 * link the server put in the message.
 */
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
