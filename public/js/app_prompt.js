/* ==========================================================================
   "Open in the app?" — on an Android phone, a shared link (room, group
   invite, copy-room link) opens the website first and asks: open it in the
   TeleCinema app, or continue in the browser. Nothing jumps to the app by
   itself.

   "Open in the app" hands this same link to the installed app
   (window.APP_PACKAGE). "Continue in browser" closes the question for this
   browser tab.
   ========================================================================== */
;(function () {
  'use strict'

  var pkg = window.APP_PACKAGE
  if (!pkg || !/Android/i.test(navigator.userAgent)) return
  // The link to hand over: this page, or the room link a signed-out visitor
  // was sent to the sign-in page from (`/?next=/room/…`).
  var LINK = /^\/(room\/|join\/|r\/)[^/]/
  var target = location.pathname + location.search
  if (location.pathname === '/') {
    target = new URLSearchParams(location.search).get('next') || ''
  }
  if (!LINK.test(target)) return
  var KEY = 'wp_app_prompt_closed'
  try {
    if (sessionStorage.getItem(KEY)) return
  } catch (e) {}

  function closed() {
    try {
      sessionStorage.setItem(KEY, '1')
    } catch (e) {}
  }

  function show() {
    var sheet = document.createElement('dialog')
    sheet.className = 'sheet app-prompt'
    sheet.innerHTML =
      '<div class="sheet-head"><h2>' + esc(T('web.openInAppTitle')) + '</h2></div>' +
      '<div class="sheet-foot">' +
      '<button class="btn" type="button" data-stay>' + esc(T('web.continueInBrowser')) + '</button>' +
      '<a class="btn btn--primary" data-open href="#">' + esc(T('web.openInApp')) + '</a>' +
      '</div>'
    // Same link, addressed to the app: Chrome hands it over on this press.
    sheet.querySelector('[data-open]').href =
      'intent://' + location.host + target +
      '#Intent;scheme=' + location.protocol.replace(':', '') + ';package=' + pkg +
      // App not installed: stay on this page instead of going to a store.
      ';S.browser_fallback_url=' + encodeURIComponent(location.href) + ';end'
    sheet.addEventListener('click', function (e) {
      if (e.target.closest('[data-stay]') || e.target === sheet) {
        closed()
        sheet.close()
      } else if (e.target.closest('[data-open]')) {
        closed()
        sheet.close()
      }
    })
    sheet.addEventListener('cancel', closed)
    document.body.appendChild(sheet)
    sheet.showModal()
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show)
  else show()
})()
