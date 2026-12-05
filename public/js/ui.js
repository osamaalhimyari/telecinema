/*
 * Shared helpers for the website pages (loaded in <head>):
 *   T(key, vars)        translated string (window.I18N from the server)
 *   api(method, url, body)  fetch an /api route with the session cookie
 *   toast(message, type)    small notice at the bottom
 *   esc(text)           HTML-escape
 *   setLang(lang), setTheme(theme)
 */
;(function () {
  'use strict'

  window.T = function (key, vars) {
    var s = (window.I18N && window.I18N[key]) || key
    if (vars) {
      for (var k in vars) s = s.split('{' + k + '}').join(String(vars[k]))
    }
    return s
  }

  window.esc = function (v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }

  /**
   * Stable id of this browser, sent as `x-device-id` (like the app's install
   * id) so server transfers started here can be listed and cancelled later.
   */
  var cachedDeviceId = null
  window.deviceId = function () {
    if (cachedDeviceId) return cachedDeviceId
    var id = null
    try {
      id = localStorage.getItem('wp_device_id_' + (window.USER_ID || 'anon'))
    } catch (e) {}
    if (!id) {
      id =
        'web-' +
        (window.crypto && crypto.randomUUID
          ? crypto.randomUUID()
          : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2))
      try {
        localStorage.setItem('wp_device_id_' + (window.USER_ID || 'anon'), id)
      } catch (e) {}
    }
    cachedDeviceId = id
    return id
  }

  /** Calls an /api route. Resolves with `data` of the `{success, data}` envelope. */
  window.api = function (method, url, body, opts) {
    opts = opts || {}
    var headers = { Accept: 'application/json', 'X-WP-Web': '1', 'x-device-id': window.deviceId() }
    var init = { method: method, credentials: 'same-origin', headers: headers, signal: opts.signal }
    if (body instanceof FormData) init.body = body
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    return fetch(url, init).then(function (r) {
      return r
        .json()
        .catch(function () {
          return {}
        })
        .then(function (b) {
          if (!r.ok || b.success === false) {
            var err = new Error((b && (b.message || b.error)) || 'request_failed')
            err.status = r.status
            err.body = b
            throw err
          }
          return b && 'data' in b ? b.data : b
        })
    })
  }

  /** Readable text for an API error code (`group_not_found` → app.groupNotFound). */
  window.errText = function (err) {
    var code = String((err && err.message) || '').replace(/_([a-z])/g, function (_, c) {
      return c.toUpperCase()
    })
    var key = 'app.' + code
    return window.I18N && window.I18N[key] ? window.I18N[key] : window.T('common.error')
  }

  /** "5 minutes ago" in the page language. */
  window.timeAgo = function (iso) {
    var t = new Date(iso).getTime()
    if (!t) return ''
    var diff = (t - Date.now()) / 1000
    var units = [
      ['year', 31536000],
      ['month', 2592000],
      ['week', 604800],
      ['day', 86400],
      ['hour', 3600],
      ['minute', 60],
    ]
    try {
      var rtf = new Intl.RelativeTimeFormat(window.LANG || 'en', { numeric: 'auto' })
      for (var i = 0; i < units.length; i++) {
        if (Math.abs(diff) >= units[i][1]) return rtf.format(Math.round(diff / units[i][1]), units[i][0])
      }
      return rtf.format(Math.round(diff / 60), 'minute')
    } catch (e) {
      return ''
    }
  }

  window.toast = window.showToast = function (message, type) {
    var t = document.createElement('div')
    t.className = 'toast' + (type ? ' toast--' + type : '')
    t.textContent = message
    document.body.appendChild(t)
    t.offsetHeight
    t.classList.add('is-visible')
    setTimeout(function () {
      t.classList.remove('is-visible')
      setTimeout(function () {
        t.remove()
      }, 300)
    }, 4000)
  }

  function setCookie(name, value) {
    document.cookie = name + '=' + value + '; path=/; max-age=31536000; samesite=lax'
  }

  window.setLang = function (lang) {
    setCookie('wp_lang', lang === 'ar' ? 'ar' : 'en')
    location.reload()
  }

  window.setTheme = function (theme) {
    theme = theme === 'light' ? 'light' : 'dark'
    setCookie('wp_theme', theme)
    document.documentElement.setAttribute('data-theme', theme)
    document.querySelectorAll('[data-toggle-theme]').forEach(function (b) {
      b.textContent = theme === 'light' ? '☾' : '☀'
    })
  }

  document.addEventListener('click', function (e) {
    var langBtn = e.target.closest && e.target.closest('[data-set-lang]')
    if (langBtn) return window.setLang(langBtn.getAttribute('data-set-lang'))
    var themeBtn = e.target.closest && e.target.closest('[data-toggle-theme]')
    if (themeBtn) {
      var cur = document.documentElement.getAttribute('data-theme')
      window.setTheme(cur === 'light' ? 'dark' : 'light')
    }
  })

  // A message left by a page we were sent away from (e.g. access removed).
  document.addEventListener('DOMContentLoaded', function () {
    try {
      var flash = sessionStorage.getItem('wp_flash')
      if (flash) {
        sessionStorage.removeItem('wp_flash')
        window.toast(flash, 'error')
      }
    } catch (e) {}
  })
})()
