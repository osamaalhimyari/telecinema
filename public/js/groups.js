/*
 * Groups home — the app's GroupsPage: my groups (owner star, "Just me" or the
 * member count, room count, avatars), create a group, join one by code/link,
 * and the public groups anyone can join with one click.
 */
;(function () {
  'use strict'

  var list = document.getElementById('groupList')
  if (!list) return

  function avatar(m) {
    if (m.avatarUrl) {
      return '<img class="avatar" src="' + esc(m.avatarUrl) + '" alt="" referrerpolicy="no-referrer" />'
    }
    return '<span class="avatar">' + esc((m.name || '?').charAt(0).toUpperCase()) + '</span>'
  }

  function render(groups) {
    if (!groups.length) {
      list.innerHTML =
        '<div class="empty"><h2>' + esc(T('app.groupsEmpty')) + '</h2></div>'
      return
    }
    list.innerHTML = groups
      .map(function (g) {
        var members = g.memberCount <= 1 ? T('app.justMe') : g.memberCount + ' ' + T('app.membersCount')
        return (
          '<a class="group-tile card" href="/group/' + g.id + '">' +
          '<span class="group-tile-icon">' + esc((g.name || '?').charAt(0).toUpperCase()) + '</span>' +
          '<span class="group-tile-main">' +
          '<span class="group-tile-name">' + esc(g.name) + (g.role === 'owner' ? ' <span title="' + esc(T('app.owner')) + '">' + icon('star', 'icon--fill') + '</span>' : '') +
          (g.isPublic ? '<span class="public-badge">' + esc(T('groups2.publicBadge')) + '</span>' : '') +
          (g.muted ? '<span class="group-muted" title="' + esc(T('groups2.mutedBadge')) + '">' + icon('bell-off') + '</span>' : '') + '</span>' +
          '<span class="group-tile-sub">' + esc(members) + ' · ' + g.roomCount + ' ' + esc(T('app.roomsCount')) + '</span>' +
          '</span>' +
          '<span class="avatar-stack">' + (g.members || []).slice(0, 5).map(avatar).join('') + '</span>' +
          '</a>'
        )
      })
      .join('')
  }

  function load() {
    api('GET', '/api/groups')
      .then(function (d) {
        render(d.groups || [])
      })
      .catch(function () {
        list.innerHTML =
          '<div class="empty"><p>' + esc(T('common.error')) + '</p><button class="btn" id="retryBtn">' + esc(T('app.retry')) + '</button></div>'
        document.getElementById('retryBtn').onclick = load
      })
  }
  load()

  /* ---- Public groups ------------------------------------------------------ */

  var publicList = document.getElementById('publicList')

  /** Error text for app.* codes, then this feature's groups2.* codes. */
  function errMsg(err) {
    var code = String((err && err.message) || '').replace(/_([a-z])/g, function (_, c) {
      return c.toUpperCase()
    })
    if (window.I18N && window.I18N['app.' + code]) return window.I18N['app.' + code]
    if (window.I18N && window.I18N['groups2.' + code]) return window.I18N['groups2.' + code]
    return T('common.error')
  }

  function renderPublic(groups) {
    if (!groups.length) {
      publicList.innerHTML = '<div class="empty"><p>' + esc(T('groups2.publicGroupsEmpty')) + '</p></div>'
      return
    }
    publicList.innerHTML = groups
      .map(function (g) {
        var members = g.memberCount + ' ' + T('app.membersCount')
        var action = g.isMember
          ? '<a class="btn btn--small" href="/group/' + g.id + '" title="' + esc(T('groups2.joined')) + '">' + icon('check') + ' ' + esc(T('groups2.open')) + '</a>'
          : '<button class="btn btn--small btn--primary" type="button" data-join-public="' + g.id + '">' + esc(T('app.join')) + '</button>'
        return (
          '<div class="group-tile public-tile card">' +
          '<span class="group-tile-icon">' + esc((g.name || '?').charAt(0).toUpperCase()) + '</span>' +
          '<span class="group-tile-main">' +
          '<span class="group-tile-name">' + esc(g.name) + '<span class="public-badge">' + esc(T('groups2.publicBadge')) + '</span></span>' +
          '<span class="group-tile-sub">' + esc(members) + ' · ' + g.roomCount + ' ' + esc(T('app.roomsCount')) + '</span>' +
          '</span>' +
          '<span class="avatar-stack">' + (g.members || []).slice(0, 5).map(avatar).join('') + '</span>' +
          action +
          '</div>'
        )
      })
      .join('')
  }

  function loadPublic() {
    if (!publicList) return
    api('GET', '/api/groups/public')
      .then(function (d) {
        renderPublic(d.groups || [])
      })
      .catch(function (err) {
        publicList.innerHTML = '<div class="empty"><p>' + esc(errMsg(err)) + '</p></div>'
      })
  }
  loadPublic()

  if (publicList) {
    publicList.addEventListener('click', function (e) {
      var b = e.target.closest('[data-join-public]')
      if (!b) return
      b.disabled = true
      api('POST', '/api/groups/' + b.getAttribute('data-join-public') + '/join')
        .then(function (d) {
          toast(T('groups2.joinedGroup', { name: d.group.name }), 'success')
          load()
          loadPublic()
        })
        .catch(function (err) {
          b.disabled = false
          toast(errMsg(err), 'error')
          loadPublic()
        })
    })
  }

  /* ---- Name dialog (new group / join) ---------------------------------- */

  var dialog = document.getElementById('nameDialog')
  var input = document.getElementById('nameInput')
  var title = document.getElementById('nameDialogTitle')
  var okBtn = document.getElementById('nameOk')
  var onOk = null

  function ask(heading, placeholder, okLabel, done) {
    title.textContent = heading
    input.value = ''
    input.placeholder = placeholder
    okBtn.textContent = okLabel
    onOk = done
    dialog.showModal()
    input.focus()
  }
  dialog.querySelector('[data-close]').onclick = function () {
    dialog.close()
  }
  document.getElementById('nameForm').addEventListener('submit', function (e) {
    e.preventDefault()
    var v = input.value.trim()
    if (!v || !onOk) return
    okBtn.disabled = true
    onOk(v)
      .then(function () {
        dialog.close()
      })
      .catch(function (err) {
        toast(errText(err), 'error')
      })
      .finally(function () {
        okBtn.disabled = false
      })
  })

  document.getElementById('newGroupBtn').onclick = function () {
    ask(T('app.newGroup'), T('app.groupNameHint'), T('app.create'), function (name) {
      return api('POST', '/api/groups', { name: name }).then(function (d) {
        location.href = '/group/' + d.group.id
      })
    })
  }

  document.getElementById('joinGroupBtn').onclick = function () {
    ask(T('app.joinGroup'), T('app.inviteCodeHint'), T('app.join'), function (value) {
      // Accept a bare code or a pasted invite link (…/join/<code>).
      var m = value.match(/\/join\/([^/?#\s]+)/)
      var code = m ? decodeURIComponent(m[1]) : value
      return api('POST', '/api/groups/join', { code: code }).then(function (d) {
        location.href = '/group/' + d.group.id
      })
    })
  }
})()
