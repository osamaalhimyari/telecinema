/*
 * Settings page — the app's settings sheet: account + sign out, display name,
 * theme, language, the soundboard library and the app version.
 *
 * The display name is kept on this browser as `wp_display_name`; the room page
 * uses it as the default name in rooms.
 */
;(function () {
  'use strict'

  var NAME_KEY = 'wp_display_name'

  /* ---- Display name (saved as you type, like the app) ----------------------- */

  var nameInput = document.getElementById('displayName')
  if (nameInput) {
    var stored = null
    try {
      stored = localStorage.getItem(NAME_KEY)
    } catch (e) {}
    nameInput.value = stored || nameInput.getAttribute('data-default') || ''
    var save = function () {
      var v = nameInput.value.trim().slice(0, 30)
      if (!v) return
      try {
        localStorage.setItem(NAME_KEY, v)
      } catch (e) {}
    }
    nameInput.addEventListener('input', save)
    nameInput.addEventListener('change', function () {
      save()
      if (nameInput.value.trim()) toast(T('web.nameSaved'))
    })
  }

  /* ---- Theme switch ------------------------------------------------------------ */

  var themeSwitch = document.getElementById('themeSwitch')
  if (themeSwitch) {
    themeSwitch.addEventListener('click', function () {
      var dark = themeSwitch.getAttribute('aria-checked') !== 'true'
      themeSwitch.setAttribute('aria-checked', dark ? 'true' : 'false')
      setTheme(dark ? 'dark' : 'light')
    })
  }

  /* ---- Sign out (confirmed first) ------------------------------------------------ */

  var signOutBtn = document.getElementById('signOutBtn')
  var sheet = document.getElementById('signOutSheet')
  if (signOutBtn && sheet) {
    signOutBtn.addEventListener('click', function () {
      sheet.showModal()
    })
    // Like the app's sign-out: the next account on this browser must not see
    // this account's transfers, so start a new device id.
    sheet.querySelector('form').addEventListener('submit', function () {
      try {
        localStorage.removeItem('wp_device_id_' + (window.USER_ID || 'anon'))
        localStorage.removeItem('wp_ops_dismissed')
      } catch (e) {}
    })
    sheet.addEventListener('click', function (e) {
      if (e.target === sheet || (e.target.closest && e.target.closest('[data-close]'))) sheet.close()
    })
  }
})()
