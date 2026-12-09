/* ==========================================================================
   Push notifications on the website (Firebase Cloud Messaging).
   --------------------------------------------------------------------------
   Off until the viewer turns them on in Settings. Turning them on asks the
   browser for permission, gets this browser's Firebase token and registers it
   with the server (POST /api/push/register); turning them off removes it.
   The server sends: "a room was created in your group" and invites to watch.

   The Firebase values come from the server (GET /api/push/config, edited in
   the admin Settings page); when they are not filled in, notifications are
   reported as unavailable and nothing else changes.

   Exposes window.WPPush = { supported, isOn, enable, disable }.
   ========================================================================== */
;(function () {
  'use strict'

  var TOKEN_KEY = 'wp_push_token'
  var SDK = 'https://www.gstatic.com/firebasejs/10.12.2/'
  var supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

  function savedToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || ''
    } catch (e) {
      return ''
    }
  }
  function saveToken(token) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token)
      else localStorage.removeItem(TOKEN_KEY)
    } catch (e) {}
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script')
      s.src = src
      s.onload = resolve
      s.onerror = function () {
        reject(new Error('script'))
      }
      document.head.appendChild(s)
    })
  }

  /** Firebase messaging + its service worker, ready to hand out a token. */
  var ready = null
  function messaging() {
    if (ready) return ready
    ready = api('GET', '/api/push/config')
      .then(function (d) {
        var cfg = d && d.web
        if (!cfg) throw new Error('unavailable')
        return loadScript(SDK + 'firebase-app-compat.js')
          .then(function () {
            return loadScript(SDK + 'firebase-messaging-compat.js')
          })
          .then(function () {
            var query = ['apiKey', 'appId', 'projectId', 'messagingSenderId']
              .map(function (k) {
                return k + '=' + encodeURIComponent(cfg[k])
              })
              .join('&')
            return navigator.serviceWorker.register('/push-sw.js?' + query, { scope: '/push-scope/' })
          })
          .then(function (registration) {
            if (!window.firebase.apps.length) window.firebase.initializeApp(cfg)
            var m = window.firebase.messaging()
            // A message while this tab is in front: show it as a notice here.
            m.onMessage(function (payload) {
              var n = (payload && payload.notification) || {}
              var link = payload && payload.data && payload.data.link
              showForeground(n.title || '', n.body || '', link)
            })
            return { m: m, registration: registration, vapidKey: cfg.vapidKey }
          })
      })
      .catch(function (err) {
        ready = null
        throw err
      })
    return ready
  }

  /** In-page notice for a push that arrives while the site is open. */
  function showForeground(title, body, link) {
    var el = document.createElement(link ? 'a' : 'div')
    el.className = 'push-notice'
    if (link) el.href = link
    el.innerHTML = '<strong>' + esc(title) + '</strong><span>' + esc(body) + '</span>'
    document.body.appendChild(el)
    setTimeout(function () {
      el.remove()
    }, 8000)
  }

  function register(token) {
    return api('POST', '/api/push/register', { token: token, platform: 'web', lang: window.LANG || 'en' }).then(function () {
      saveToken(token)
    })
  }

  /**
   * Turns notifications on for this browser. Rejects with Error('blocked')
   * when the browser refuses permission and Error('unavailable') when the
   * site has no push configuration.
   */
  function enable() {
    if (!supported) return Promise.reject(new Error('unavailable'))
    return Notification.requestPermission().then(function (permission) {
      if (permission !== 'granted') throw new Error('blocked')
      return messaging().then(function (fb) {
        return fb.m.getToken({ vapidKey: fb.vapidKey, serviceWorkerRegistration: fb.registration }).then(function (token) {
          if (!token) throw new Error('unavailable')
          return register(token)
        })
      })
    })
  }

  /** Turns notifications off for this browser. */
  function disable() {
    var token = savedToken()
    saveToken('')
    var gone = token ? api('POST', '/api/push/unregister', { token: token }).catch(function () {}) : Promise.resolve()
    return gone.then(function () {
      if (!ready) return
      return ready
        .then(function (fb) {
          return fb.m.deleteToken()
        })
        .catch(function () {})
    })
  }

  function isOn() {
    return supported && !!savedToken() && Notification.permission === 'granted'
  }

  window.WPPush = { supported: supported, isOn: isOn, enable: enable, disable: disable }

  // Already on: keep listening on this page, and re-register when Firebase
  // has rotated the token.
  if (isOn() && window.USER_ID) {
    messaging()
      .then(function (fb) {
        return fb.m.getToken({ vapidKey: fb.vapidKey, serviceWorkerRegistration: fb.registration })
      })
      .then(function (token) {
        if (token && token !== savedToken()) return register(token)
      })
      .catch(function () {})
  }

  /* ---- Settings page: the on / off switch ---------------------------------- */

  var sw = document.getElementById('pushSwitch')
  if (sw) {
    var show = function () {
      sw.setAttribute('aria-checked', isOn() ? 'true' : 'false')
    }
    show()
    sw.addEventListener('click', function () {
      if (sw.disabled) return
      sw.disabled = true
      var job = isOn()
        ? disable()
        : enable().catch(function (err) {
            toast(T(err && err.message === 'blocked' ? 'push.blocked' : 'push.unavailable'), 'error')
          })
      job.then(function () {
        sw.disabled = false
        show()
      })
    })
    // Signing out: this browser stops receiving the account's notifications.
    var signOut = document.querySelector('#signOutSheet form')
    if (signOut) {
      signOut.addEventListener('submit', function (e) {
        if (!savedToken() || signOut.dataset.pushDone) return
        e.preventDefault()
        signOut.dataset.pushDone = '1'
        disable().then(function () {
          signOut.submit()
        })
      })
    }
  }
})()
