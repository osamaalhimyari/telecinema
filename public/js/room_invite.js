/* ==========================================================================
   Invite to watch — sends a push notification about this room to its group:
   everyone else, or one chosen member (POST /api/rooms/:slug/invite).
   The button (#inviteBtn) is in the room header.
   ========================================================================== */
;(function () {
  'use strict'

  var btn = document.getElementById('inviteBtn')
  var groupId = window.ROOM_GROUP_ID
  if (!btn || !groupId || !window.USER_ID) {
    if (btn) btn.hidden = true
    return
  }
  var slug = window.ROOM_SLUG
  var sheet = null
  var listEl = null
  var busy = false

  function build() {
    sheet = document.createElement('dialog')
    sheet.className = 'sheet invite-sheet'
    sheet.innerHTML =
      '<div class="sheet-head"><h2>' + esc(T('push.inviteTitle')) + '</h2>' +
      '<button class="btn btn--small" type="button" data-close aria-label="' + esc(T('app.close')) + '">' + icon('x') + '</button></div>' +
      '<div class="sheet-body invite-list"><div class="spinner"></div></div>'
    document.body.appendChild(sheet)
    listEl = sheet.querySelector('.invite-list')
    sheet.addEventListener('click', function (e) {
      if (e.target === sheet || e.target.closest('[data-close]')) return sheet.close()
      var row = e.target.closest('[data-invite]')
      if (row) send(row.getAttribute('data-invite'))
    })
  }

  function render(members) {
    var others = members.filter(function (m) {
      return String(m.id) !== String(window.USER_ID)
    })
    listEl.innerHTML =
      '<button class="invite-row" type="button" data-invite="all">' +
      '<span class="avatar invite-avatar">' + icon('users') + '</span>' +
      '<strong>' + esc(T('push.inviteAll')) + '</strong></button>' +
      others
        .map(function (m) {
          var avatar = m.avatarUrl
            ? '<img class="avatar invite-avatar" src="' + esc(m.avatarUrl) + '" alt="" referrerpolicy="no-referrer" />'
            : '<span class="avatar invite-avatar">' + esc(String(m.name || '?').charAt(0).toUpperCase()) + '</span>'
          return '<button class="invite-row" type="button" data-invite="' + esc(m.id) + '">' + avatar + '<span dir="auto">' + esc(m.name) + '</span></button>'
        })
        .join('')
  }

  function send(target) {
    if (busy) return
    busy = true
    var body = target === 'all' ? {} : { userIds: [Number(target)] }
    api('POST', '/api/rooms/' + encodeURIComponent(slug) + '/invite', body)
      .then(function (d) {
        if (d && d.devices === 0) toast(T('push.inviteNoDevices'))
        else if (d && d.sent === 0) toast(T('push.inviteFailed'), 'error')
        else toast(T('push.inviteSent'), 'success')
      })
      .catch(function (err) {
        var unavailable = err && /push_not_configured/.test(String(err.message || err))
        toast(unavailable ? T('push.unavailable') : T('app.errorRequestFailed'), 'error')
      })
      .then(function () {
        busy = false
        sheet.close()
      })
  }

  btn.addEventListener('click', function () {
    if (!sheet) build()
    sheet.showModal()
    api('GET', '/api/groups/' + encodeURIComponent(groupId))
      .then(function (d) {
        render((d && d.group && d.group.members) || [])
      })
      .catch(function () {
        render([])
      })
  })
})()
