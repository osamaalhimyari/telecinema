/*
 * Group page — the app's GroupPage: Rooms and Favorites tabs, the members
 * sheet (invite link + QR, public switch, remove, rename, delete, leave), and
 * a copy-room share link per room.
 *
 * Rooms tab like the app's RoomsPage: search, filter chips (All, starred,
 * Recent, categories present), live viewer counts, star per room. Stars and
 * recents are kept on this device, per user, like the app.
 */
;(function () {
  'use strict'

  var page = document.getElementById('groupPage')
  if (!page) return
  var groupId = Number(page.getAttribute('data-group-id'))
  var userId = page.getAttribute('data-user-id') || 'anon'
  var group = null
  var rooms = []
  var counts = {}
  var filter = 'all'
  var query = ''

  /* ---- Local stars / recents (per user, like the app) ------------------- */

  var STAR_KEY = 'wp_stars_' + userId
  var RECENT_KEY = 'wp_recent_' + userId
  function readList(key) {
    try {
      return JSON.parse(localStorage.getItem(key) || '[]')
    } catch (e) {
      return []
    }
  }
  function writeList(key, list) {
    try {
      localStorage.setItem(key, JSON.stringify(list))
    } catch (e) {}
  }
  function isStarred(slug) {
    return readList(STAR_KEY).indexOf(slug) >= 0
  }
  function toggleStar(slug) {
    var list = readList(STAR_KEY)
    var i = list.indexOf(slug)
    if (i >= 0) list.splice(i, 1)
    else list.push(slug)
    writeList(STAR_KEY, list)
  }

  /* ---- Tabs ------------------------------------------------------------- */

  var favLoaded = false
  document.querySelectorAll('.tab[data-tab]').forEach(function (tab) {
    tab.addEventListener('click', function () {
      document.querySelectorAll('.tab[data-tab]').forEach(function (t) {
        t.classList.toggle('is-active', t === tab)
      })
      var fav = tab.getAttribute('data-tab') === 'favorites'
      document.getElementById('roomsPane').hidden = fav
      document.getElementById('favoritesPane').hidden = !fav
      if (fav && !favLoaded) loadFavorites()
    })
  })

  /* ---- Group + members --------------------------------------------------- */

  function avatar(m) {
    if (m.avatarUrl) return '<img class="avatar" src="' + esc(m.avatarUrl) + '" alt="" referrerpolicy="no-referrer" />'
    return '<span class="avatar">' + esc((m.name || '?').charAt(0).toUpperCase()) + '</span>'
  }

  function noAccess() {
    page.innerHTML =
      '<div class="empty"><h2>' + esc(T('app.groupNoAccess')) + '</h2><p>' + esc(T('app.groupNoAccessHint')) +
      '</p><a class="btn" href="/">' + esc(T('app.goBack')) + '</a></div>'
  }

  function loadGroup() {
    return api('GET', '/api/groups/' + groupId)
      .then(function (d) {
        group = d.group
        document.getElementById('groupName').textContent = group.name
        document.getElementById('publicBadge').hidden = !group.isPublic
        document.title = 'TeleCinema — ' + group.name
        document.getElementById('memberAvatars').innerHTML = group.members.slice(0, 4).map(avatar).join('')
        document.getElementById('memberCount').textContent =
          group.memberCount <= 1 ? T('app.justMe') : group.memberCount + ' ' + T('app.membersCount')
        renderMute()
        renderHeaderActions()
        if (document.getElementById('membersSheet').open) renderMembers()
      })
      .catch(function (err) {
        if (err.status === 404 || err.status === 403) noAccess()
        else toast(errText(err), 'error')
        throw err
      })
  }

  /* ---- Mute: no group-wide notifications for me ---------------------------- */

  var muteBtn = document.getElementById('muteBtn')
  function renderMute() {
    if (!muteBtn || !group || typeof group.muted !== 'boolean') return
    var label = T(group.muted ? 'groups2.unmuteGroup' : 'groups2.muteGroup')
    muteBtn.hidden = false
    muteBtn.setAttribute('aria-pressed', group.muted ? 'true' : 'false')
    muteBtn.setAttribute('aria-label', label)
    muteBtn.title = label
    setIcon(muteBtn, group.muted ? 'bell-off' : 'bell')
  }
  if (muteBtn) {
    muteBtn.addEventListener('click', function () {
      if (!group) return
      var next = !group.muted
      muteBtn.disabled = true
      api('PATCH', '/api/groups/' + groupId + '/mute', { muted: next })
        .then(function (d) {
          group.muted = !!(d && typeof d.muted === 'boolean' ? d.muted : next)
          renderMute()
          toast(T(group.muted ? 'groups2.groupMuted' : 'groups2.groupUnmuted'), 'success')
        })
        .catch(function (err) {
          toast(errMsg(err), 'error')
        })
        .finally(function () {
          muteBtn.disabled = false
        })
    })
  }

  /* ---- Rooms ------------------------------------------------------------- */

  var grid = document.getElementById('roomGrid')

  /** "Starts 21:00 · in 25 minutes" while a room's watch time is ahead. */
  function upcomingLabel(r) {
    var t = r.startsAt ? new Date(r.startsAt).getTime() : NaN
    if (!isFinite(t) || t <= Date.now()) return ''
    return T('room.startsAt', { time: formatWhen(r.startsAt) }) + ' · ' + timeAgo(r.startsAt)
  }
  // Keep the countdowns fresh.
  setInterval(function () {
    if (rooms.some(function (r) { return !!r.startsAt })) renderRooms()
  }, 60000)

  function loadRooms() {
    return api('GET', '/api/rooms?groupId=' + groupId).then(function (d) {
      rooms = d.rooms || []
      rooms.forEach(function (r) {
        if (counts[r.slug] == null) counts[r.slug] = r.viewerCount || 0
      })
      renderFilters()
      renderRooms()
    })
  }

  function renderFilters() {
    var cats = []
    rooms.forEach(function (r) {
      if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category)
    })
    var chips = [
      ['all', T('app.categoryAll')],
      ['starred', T('app.favorites'), 'star'],
      ['recent', T('app.recent'), 'clock'],
    ].concat(
      cats.map(function (c) {
        var key = 'app.category' + c.charAt(0).toUpperCase() + c.slice(1)
        return ['cat:' + c, window.I18N[key] || c]
      })
    )
    document.getElementById('roomFilters').innerHTML = chips
      .map(function (c) {
        return '<button class="chip' + (filter === c[0] ? ' is-active' : '') + '" type="button" data-filter="' + esc(c[0]) + '">' + (c[2] ? icon(c[2]) + ' ' : '') + esc(c[1]) + '</button>'
      })
      .join('')
  }

  document.getElementById('roomFilters').addEventListener('click', function (e) {
    var chip = e.target.closest('[data-filter]')
    if (!chip) return
    filter = chip.getAttribute('data-filter')
    renderFilters()
    renderRooms()
  })
  document.getElementById('roomSearch').addEventListener('input', function (e) {
    query = e.target.value.trim().toLowerCase()
    renderRooms()
  })

  function visibleRooms() {
    var list = rooms.slice()
    if (filter === 'starred') {
      list = list.filter(function (r) {
        return isStarred(r.slug)
      })
    } else if (filter === 'recent') {
      var recent = readList(RECENT_KEY)
      list = list
        .filter(function (r) {
          return recent.indexOf(r.slug) >= 0
        })
        .sort(function (a, b) {
          return recent.indexOf(a.slug) - recent.indexOf(b.slug)
        })
    } else if (filter.indexOf('cat:') === 0) {
      var cat = filter.slice(4)
      list = list.filter(function (r) {
        return r.category === cat
      })
    }
    if (query) {
      list = list.filter(function (r) {
        return r.name.toLowerCase().indexOf(query) >= 0
      })
    }
    return list
  }

  function renderRooms() {
    if (!rooms.length) {
      grid.innerHTML =
        '<div class="empty"><h2>' + esc(T('app.roomsEmpty')) + '</h2>' +
        '<a class="btn btn--primary" href="/create?groupId=' + groupId + '">' + icon('plus') + ' ' + esc(T('app.createRoom')) + '</a></div>'
      return
    }
    var list = visibleRooms()
    if (!list.length) {
      grid.innerHTML = '<div class="empty"><p>' + esc(T('app.roomsNoResults')) + '</p></div>'
      return
    }
    grid.innerHTML = list
      .map(function (r) {
        var thumb = r.thumbnailFilename
          ? '<img class="room-thumb-img" src="/thumbnails/' + esc(r.thumbnailFilename) + '" alt="" loading="lazy" onerror="this.classList.add(\'is-broken\')" />'
          : '<span class="room-thumb-fallback" aria-hidden="true">' + icon('film') + '</span>'
        var n = counts[r.slug] || 0
        var upcoming = upcomingLabel(r)
        return (
          '<a class="room-card" href="/room/' + esc(r.slug) + '" data-slug="' + esc(r.slug) + '">' +
          '<div class="room-thumb">' + thumb +
          (r.hasPassword ? '<span class="lock-badge" title="' + esc(T('app.passwordProtected')) + '">' + icon('lock') + '</span>' : '') +
          (r.roomType === 'external' ? '<span class="room-badge">' + esc(T('app.externalBadge')) + '</span>' : '') +
          '<button class="share-btn" type="button" data-share="' + esc(r.slug) + '" title="' + esc(T('groups2.copyRoomLink')) + '" aria-label="' + esc(T('groups2.copyRoomLink')) + '">' + icon('link') + '</button>' +
          '<button class="star-btn' + (isStarred(r.slug) ? ' is-on' : '') + '" type="button" data-star="' + esc(r.slug) + '" aria-label="' + esc(T('app.favorites')) + '" title="' + esc(T('app.favorites')) + '">' +
          icon('star', isStarred(r.slug) ? 'icon--fill' : '') + '</button>' +
          '<span class="viewer-badge' + (n > 0 ? ' is-live' : '') + '"><span class="live-dot"></span><span class="viewer-count">' + n +
          '</span> <span class="viewer-label">' + esc(T('app.watching')) + '</span></span>' +
          '</div>' +
          '<div class="room-card-body"><div class="room-card-body-left"><h2 class="room-card-title">' + esc(r.name) + '</h2>' +
          (upcoming
            ? '<span class="room-card-meta room-card-starts">' + icon('clock') + ' ' + esc(upcoming) + '</span>'
            : '<span class="room-card-meta">' + esc(timeAgo(r.createdAt) || r.createdAgo || '') + '</span>') +
          '</div></div>' +
          '</a>'
        )
      })
      .join('')
  }

  /** Error text for app.* codes, then this feature's groups2.* codes. */
  function errMsg(err) {
    var code = String((err && err.message) || '').replace(/_([a-z])/g, function (_, c) {
      return c.toUpperCase()
    })
    if (window.I18N && window.I18N['app.' + code]) return window.I18N['app.' + code]
    if (window.I18N && window.I18N['groups2.' + code]) return window.I18N['groups2.' + code]
    return T('common.error')
  }

  /** Copy-room share link: create it and copy it (share sheet as fallback). */
  function shareRoomLink(slug, name) {
    api('POST', '/api/rooms/' + encodeURIComponent(slug) + '/share-link')
      .then(function (d) {
        return navigator.clipboard.writeText(d.url).then(
          function () {
            toast(T('common.copied'), 'success')
          },
          function () {
            if (navigator.share) return navigator.share({ title: name, url: d.url }).catch(function () {})
            toast(d.url)
          }
        )
      })
      .catch(function (err) {
        toast(errMsg(err), 'error')
      })
  }

  grid.addEventListener('click', function (e) {
    var share = e.target.closest('[data-share]')
    if (share) {
      e.preventDefault()
      var slug = share.getAttribute('data-share')
      var room = rooms.filter(function (r) {
        return r.slug === slug
      })[0]
      shareRoomLink(slug, room ? room.name : '')
      return
    }
    var star = e.target.closest('[data-star]')
    if (star) {
      e.preventDefault()
      toggleStar(star.getAttribute('data-star'))
      renderRooms()
    }
  })

  // Live viewer counts, like the app's home socket.
  try {
    var socket = io({ auth: { token: window.WS_TOKEN || '' } })
    socket.on('connect', function () {
      socket.emit('join_home')
    })
    socket.on('viewer_counts', function (data) {
      if (!data || !data.counts) return
      Object.keys(data.counts).forEach(function (s) {
        counts[s] = data.counts[s]
      })
      renderRooms()
    })
    socket.on('viewer_count', function (data) {
      if (!data || !data.slug) return
      counts[data.slug] = data.count
      renderRooms()
    })
  } catch (e) {}

  /* ---- Favorites tab ------------------------------------------------------ */

  function titleUrl(f) {
    var m = f.media || {}
    var type = encodeURIComponent(m.type || f.mediaType || 'movie')
    var id = encodeURIComponent(m.id || f.mediaId)
    return m.source === 'egybest' ? '/cinema/title/' + type + '/' + id : '/title/' + type + '/' + id
  }

  function loadFavorites() {
    favLoaded = true
    var box = document.getElementById('favGrid')
    api('GET', '/api/favorites?groupId=' + groupId)
      .then(function (d) {
        var favs = d.favorites || []
        if (!favs.length) {
          box.innerHTML = '<div class="empty"><h2>' + esc(T('app.favoritesEmpty')) + '</h2></div>'
          return
        }
        box.innerHTML = favs
          .map(function (f) {
            var m = f.media || {}
            return (
              '<a class="poster-card" href="' + titleUrl(f) + '">' +
              (m.poster ? '<img src="' + esc(m.poster) + '" alt="" loading="lazy" />' : '<span class="poster-fallback">' + icon('film') + '</span>') +
              '<button class="poster-heart is-on" type="button" data-unfav="' + esc(f.mediaId) + '" aria-label="' + esc(T('browse.removeFavorite')) + '" title="' + esc(T('browse.removeFavorite')) + '">' + icon('heart', 'icon--fill') + '</button>' +
              '<span class="poster-name">' + esc(m.name || f.mediaId) + '</span>' +
              '</a>'
            )
          })
          .join('')
      })
      .catch(function (err) {
        box.innerHTML = '<div class="empty"><p>' + esc(errText(err)) + '</p></div>'
      })
  }

  document.getElementById('favGrid').addEventListener('click', function (e) {
    var b = e.target.closest('[data-unfav]')
    if (!b) return
    e.preventDefault()
    api('DELETE', '/api/favorites/' + encodeURIComponent(b.getAttribute('data-unfav')) + '?groupId=' + groupId)
      .then(loadFavorites)
      .catch(function (err) {
        toast(errText(err), 'error')
      })
  })

  /* ---- Prompt / confirm sheet --------------------------------------------- */

  var promptSheet = document.getElementById('promptSheet')
  var promptInput = document.getElementById('promptInput')
  var promptOk = document.getElementById('promptOk')
  var promptAction = null
  promptSheet.querySelector('[data-close]').onclick = function () {
    promptSheet.close()
  }
  function prompt(opts) {
    document.getElementById('promptTitle').textContent = opts.title
    document.getElementById('promptText').textContent = opts.text || ''
    promptInput.hidden = !opts.input
    promptInput.value = opts.value || ''
    promptOk.textContent = opts.ok
    promptOk.classList.toggle('btn--danger', !!opts.danger)
    promptAction = opts.action
    promptSheet.showModal()
    if (opts.input) promptInput.focus()
  }
  document.getElementById('promptForm').addEventListener('submit', function (e) {
    e.preventDefault()
    if (!promptAction) return
    var v = promptInput.value.trim()
    if (!promptInput.hidden && !v) return
    promptOk.disabled = true
    promptAction(v)
      .then(function () {
        promptSheet.close()
      })
      .catch(function (err) {
        toast(errText(err), 'error')
      })
      .finally(function () {
        promptOk.disabled = false
      })
  })

  /* ---- Members sheet ------------------------------------------------------ */

  var membersSheet = document.getElementById('membersSheet')
  membersSheet.querySelector('[data-close]').onclick = function () {
    membersSheet.close()
  }
  document.getElementById('membersBtn').onclick = function () {
    if (!group) return
    renderMembers()
    membersSheet.showModal()
  }

  /* ---- Header: invite sheet + options menu --------------------------------- */

  var inviteSheet = document.getElementById('inviteSheet')
  var inviteBtn = document.getElementById('inviteBtn')
  var menuBtn = document.getElementById('groupMenuBtn')
  var menu = document.getElementById('groupMenu')
  inviteSheet.querySelector('[data-close]').onclick = function () {
    inviteSheet.close()
  }
  inviteBtn.onclick = function () {
    if (!group) return
    renderInvite()
    inviteSheet.showModal()
  }

  /** Header buttons that depend on the role (called after every group load). */
  function renderHeaderActions() {
    var owner = group.role === 'owner'
    inviteBtn.hidden = !owner
    menuBtn.hidden = false
    if (inviteSheet.open) renderInvite()
    if (!menu.hidden) renderMenu()
  }

  function renderInvite() {
    var html = ''
    if (group.invite) {
        html +=
          '<p class="muted">' + esc(T('app.inviteHint')) + '</p>' +
          '<div class="invite-link"><input class="input" readonly value="' + esc(group.invite.url) + '" /></div>' +
          '<div class="invite-qr" id="inviteQr" title="' + esc(T('app.scanToJoin')) + '"></div>' +
          '<div class="chips">' +
          '<button class="btn btn--small" data-act="copy">' + esc(T('app.copyLink')) + '</button>' +
          (navigator.share ? '<button class="btn btn--small" data-act="share">' + esc(T('app.share')) + '</button>' : '') +
          '<button class="btn btn--small" data-act="reset">' + esc(T('app.resetInvite')) + '</button>' +
          '<button class="btn btn--small btn--danger" data-act="disable">' + esc(T('app.disableInvite')) + '</button>' +
          '</div>'
    } else {
      html += '<p class="muted">' + esc(T('groups2.inviteOff')) + '</p>' +
        '<button class="btn btn--primary" data-act="reset">' + esc(T('app.createInvite')) + '</button>'
    }
    document.getElementById('inviteBody').innerHTML = html
    if (group.invite && window.QR) {
      var box = document.getElementById('inviteQr')
      if (box) box.innerHTML = window.QR.svg(group.invite.url, 4)
    }
  }

  function renderMenu() {
    var owner = group.role === 'owner'
    var html = ''
    if (owner) {
      html += '<button class="menu-item" role="menuitem" data-act="rename">' + icon('pencil') + '<span>' + esc(T('app.renameGroup')) + '</span></button>'
      if (!group.isLegacy) {
        html +=
          '<button class="menu-item" role="menuitemcheckbox" data-act="public" aria-checked="' + (group.isPublic ? 'true' : 'false') + '">' +
          icon('globe') + '<span>' + esc(T('groups2.publicSwitch')) + '</span>' +
          '<span class="switch switch--sm" aria-hidden="true" aria-checked="' + (group.isPublic ? 'true' : 'false') + '"></span></button>'
      }
      html += '<div class="menu-sep"></div>' +
        '<button class="menu-item menu-item--danger" role="menuitem" data-act="delete">' + icon('trash') + '<span>' + esc(T('app.deleteGroup')) + '</span></button>'
    } else {
      html += '<button class="menu-item menu-item--danger" role="menuitem" data-act="leave">' + icon('logout') + '<span>' + esc(T('app.leaveGroup')) + '</span></button>'
    }
    menu.innerHTML = html
  }

  function closeMenu() {
    menu.hidden = true
    menuBtn.setAttribute('aria-expanded', 'false')
  }
  menuBtn.onclick = function (e) {
    e.stopPropagation()
    if (!group) return
    if (!menu.hidden) return closeMenu()
    renderMenu()
    menu.hidden = false
    menuBtn.setAttribute('aria-expanded', 'true')
  }
  document.addEventListener('click', function (e) {
    if (!menu.hidden && !e.target.closest('.menu-wrap')) closeMenu()
  })
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !menu.hidden) closeMenu()
  })

  function renderMembers() {
    var owner = group.role === 'owner'
    var html = '<div class="list card">'
    group.members.forEach(function (m) {
      var you = String(m.id) === String(userId)
      html +=
        '<div class="list-row">' + avatar(m) +
        '<div class="list-row-main"><div class="list-row-title">' + esc(m.name) + (you ? ' <span class="muted">(' + esc(T('app.you')) + ')</span>' : '') + '</div>' +
        (m.role === 'owner' ? '<div class="list-row-sub">' + icon('star', 'icon--fill') + ' ' + esc(T('app.owner')) + '</div>' : '') + '</div>' +
        (owner && !you ? '<button class="btn btn--small btn--danger" data-remove="' + m.id + '" data-name="' + esc(m.name) + '">' + esc(T('app.remove')) + '</button>' : '') +
        '</div>'
    })
    html += '</div>'
    document.getElementById('membersBody').innerHTML = html
  }

  /** One handler for the members sheet, the invite sheet and the options menu. */
  function onGroupAction(e) {
    var rm = e.target.closest('[data-remove]')
    if (rm) {
      var uid = rm.getAttribute('data-remove')
      return prompt({
        title: T('app.removeMember'),
        text: rm.getAttribute('data-name') + ' — ' + T('app.removeMemberConfirm'),
        ok: T('app.remove'),
        danger: true,
        action: function () {
          return api('DELETE', '/api/groups/' + groupId + '/members/' + uid).then(loadGroup)
        },
      })
    }
    var btn = e.target.closest('[data-act]')
    if (!btn) return
    var act = btn.getAttribute('data-act')
    if (btn.closest('#groupMenu') && act !== 'public') closeMenu()
    if (act === 'copy') {
      navigator.clipboard.writeText(group.invite.url).then(function () {
        toast(T('common.copied'), 'success')
      })
    } else if (act === 'share') {
      navigator.share({ title: group.name, url: group.invite.url }).catch(function () {})
    } else if (act === 'reset') {
      api('POST', '/api/groups/' + groupId + '/invite').then(loadGroup).catch(function (err) {
        toast(errText(err), 'error')
      })
    } else if (act === 'disable') {
      api('DELETE', '/api/groups/' + groupId + '/invite').then(loadGroup).catch(function (err) {
        toast(errText(err), 'error')
      })
    } else if (act === 'public') {
      var next = !group.isPublic
      btn.disabled = true
      api('PATCH', '/api/groups/' + groupId, { isPublic: next })
        .then(function () {
          toast(T(next ? 'groups2.nowPublic' : 'groups2.nowPrivate'), 'success')
          return loadGroup()
        })
        .catch(function (err) {
          btn.disabled = false
          toast(errMsg(err), 'error')
        })
    } else if (act === 'rename') {
      prompt({
        title: T('app.renameGroup'),
        input: true,
        value: group.name,
        ok: T('app.save'),
        action: function (name) {
          return api('PATCH', '/api/groups/' + groupId, { name: name }).then(loadGroup)
        },
      })
    } else if (act === 'delete') {
      prompt({
        title: T('app.deleteGroup'),
        text: T('app.deleteGroupConfirm') + ' ' + T('app.deleteGroupHint'),
        ok: T('app.delete'),
        danger: true,
        action: function () {
          return api('DELETE', '/api/groups/' + groupId).then(function () {
            location.href = '/'
          })
        },
      })
    } else if (act === 'leave') {
      prompt({
        title: T('app.leaveGroup'),
        text: T('app.leaveGroupConfirm'),
        ok: T('app.leaveGroup'),
        danger: true,
        action: function () {
          return api('DELETE', '/api/groups/' + groupId + '/members/' + userId).then(function () {
            location.href = '/'
          })
        },
      })
    }
  }
  document.getElementById('membersBody').addEventListener('click', onGroupAction)
  document.getElementById('inviteBody').addEventListener('click', onGroupAction)
  menu.addEventListener('click', onGroupAction)

  loadGroup().then(loadRooms).catch(function () {})
})()
