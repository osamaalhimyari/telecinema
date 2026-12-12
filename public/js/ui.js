/*
 * Shared helpers for the website pages (loaded in <head>):
 *   T(key, vars)        translated string (window.I18N from the server)
 *   api(method, url, body)  fetch an /api route with the session cookie
 *   toast(message, type)    small notice at the bottom
 *   esc(text)           HTML-escape
 *   icon(name, cls)     an icon from the site's set (public/icons.svg), as HTML
 *   setIcon(el, name)   show that icon in an element (no redraw when unchanged)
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

  /** Keep in step with ICONS_VERSION in start/view.ts. */
  var ICONS_VERSION = 6
  window.icon = function (name, cls) {
    return (
      '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false">' +
      '<use href="/icons.svg?v=' + ICONS_VERSION + '#i-' + String(name).replace(/[^a-z0-9-]/g, '') + '"></use></svg>'
    )
  }

  /** Swaps the icon shown by a button that changes state (play/pause, lock…). */
  window.setIcon = function (el, name) {
    if (!el || el.getAttribute('data-icon') === name) return
    el.setAttribute('data-icon', name)
    el.innerHTML = window.icon(name)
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

  /**
   * A scheduled time in the viewer's local time and page language: "21:00"
   * today, "Tomorrow 21:00", "Tue 21:00" this week, else "12 Dec 21:00".
   */
  window.formatWhen = function (iso) {
    var d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    var lang = window.LANG || 'en'
    var time = d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })
    var today = new Date()
    today.setHours(0, 0, 0, 0)
    var day = new Date(d.getTime())
    day.setHours(0, 0, 0, 0)
    var days = Math.round((day.getTime() - today.getTime()) / 86400000)
    if (days === 0) return time
    if (days === 1) {
      try {
        var rel = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(1, 'day')
        return rel.charAt(0).toUpperCase() + rel.slice(1) + ' ' + time
      } catch (e) {}
    }
    if (days > 1 && days < 7) return d.toLocaleDateString(lang, { weekday: 'short' }) + ' ' + time
    return d.toLocaleDateString(lang, { day: 'numeric', month: 'short' }) + ' ' + time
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

  /** Signed in: the choice is saved on the account (all devices + notification language). */
  function savePreference(body) {
    if (!window.USER_ID || !window.api) return Promise.resolve()
    return window.api('PATCH', '/api/auth/preferences', body).catch(function () {})
  }

  window.setLang = function (lang) {
    lang = lang === 'ar' ? 'ar' : 'en'
    setCookie('wp_lang', lang)
    savePreference({ lang: lang }).then(function () {
      location.reload()
    })
  }

  window.setTheme = function (theme) {
    theme = theme === 'light' ? 'light' : 'dark'
    setCookie('wp_theme', theme)
    savePreference({ theme: theme })
    document.documentElement.setAttribute('data-theme', theme)
    document.querySelectorAll('[data-toggle-theme]').forEach(function (b) {
      b.innerHTML = window.icon(theme === 'light' ? 'moon' : 'sun')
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
