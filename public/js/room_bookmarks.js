/* ==========================================================================
   Room bookmarks — saved positions in this room, kept on this browser only
   (like the app's bookmark sheet). Add the current position with an optional
   name, tap one to seek everyone there, rename, delete. Each bookmark is also
   drawn as a tick on the seek bar.
   Stored as localStorage `wp_bookmarks_<slug>` = [{id, positionMs, name?,
   episodeId?}], newest first — the same shape the app uses. In a room with
   several videos each video has its own bookmarks (`episodeId`); a deleted
   video's bookmarks go with it.
   ========================================================================== */
;(function () {
  'use strict'

  var Room = window.Room
  var btn = document.getElementById('bookmarksBtn')
  if (!Room) return
  var KEY = 'wp_bookmarks_' + Room.slug
  // No video in the room: bookmarks of the deleted one are stops of nothing.
  if (Room.type === 'empty') {
    try {
      localStorage.removeItem(KEY)
    } catch (e) {}
  }
  if (!btn || !Room.video) return

  var ticks = document.getElementById('seekTicks')
  var video = Room.video

  function load() {
    try {
      var list = JSON.parse(localStorage.getItem(KEY) || '[]')
      return Array.isArray(list)
        ? list.filter(function (b) {
            return b && typeof b.id === 'string' && typeof b.positionMs === 'number'
          })
        : []
    } catch (e) {
      return []
    }
  }
  function store(list) {
    try {
      if (list.length) localStorage.setItem(KEY, JSON.stringify(list))
      else localStorage.removeItem(KEY)
    } catch (e) {}
    renderTicks()
    if (sheet && sheet.open) renderList()
  }

  /** The bookmarks of the video now playing (ones without a video id show on all). */
  function current() {
    var ep = Room.episodeId || null
    return load().filter(function (b) {
      return !b.episodeId || b.episodeId === ep
    })
  }

  /** "1h 2m 3s" / "2m 3s", like the app's bookmark list. */
  function fmt(ms) {
    var total = Math.max(0, Math.floor(ms / 1000))
    var h = Math.floor(total / 3600)
    var m = Math.floor((total % 3600) / 60)
    var s = total % 60
    return h > 0 ? h + 'h ' + m + 'm ' + s + 's' : m + 'm ' + s + 's'
  }

  /* ---- Seek bar ticks ------------------------------------------------------ */

  function renderTicks() {
    if (!ticks) return
    var dur = Room.duration()
    ticks.innerHTML = ''
    if (!dur) return
    current().forEach(function (b) {
      var pct = Math.min(100, Math.max(0, (b.positionMs / 1000 / dur) * 100))
      var t = document.createElement('span')
      t.className = 'bm-tick'
      t.style.left = pct + '%'
      t.title = b.name || fmt(b.positionMs)
      ticks.appendChild(t)
    })
  }
  video.addEventListener('loadedmetadata', renderTicks)
  video.addEventListener('durationchange', renderTicks)
  window.addEventListener('storage', function (e) {
    if (e.key === KEY) store(load())
  })
  renderTicks()

  // Another video plays: show its bookmarks. When the room first gets several
  // videos, the bookmarks saved so far belong to the one that was playing.
  Room.on('episode', function (e) {
    if (e && e.became && e.id) {
      var list = load()
      var changed = false
      list.forEach(function (b) {
        if (!b.episodeId) {
          b.episodeId = e.id
          changed = true
        }
      })
      if (changed) return store(list)
    }
    store(load())
  })
  // A video was deleted: its bookmarks go with it.
  Room.on('episodes', function (d) {
    var ids = (d && d.ids) || []
    if (!ids.length) return
    var list = load()
    var kept = list.filter(function (b) {
      return !b.episodeId || ids.indexOf(b.episodeId) !== -1
    })
    if (kept.length !== list.length) store(kept)
  })

  /* ---- The sheet ---------------------------------------------------------- */

  var sheet = null
  var editingId = null

  function build() {
    sheet = document.createElement('dialog')
    sheet.className = 'sheet bm-sheet'
    sheet.innerHTML =
      '<div class="sheet-head"><h2>' + esc(T('app.bookmarks')) + '</h2>' +
      '<button class="btn btn--small" type="button" data-close aria-label="' + esc(T('app.close')) + '" title="' + esc(T('app.close')) + '">' + icon('x') + '</button></div>' +
      '<div class="sheet-body">' +
      '<form class="bm-add" data-add>' +
      '<input class="input" maxlength="60" data-name placeholder="' + esc(T('app.bookmarkNameHint')) + '" aria-label="' + esc(T('app.bookmarkName')) + '" />' +
      '<button class="btn btn--primary" type="submit">' + icon('plus') + ' ' + esc(T('app.addBookmark')) + '</button>' +
      '</form>' +
      '<div class="list bm-list" data-list></div>' +
      '</div>'
    sheet.addEventListener('click', onClick)
    sheet.addEventListener('submit', onSubmit)
    sheet.addEventListener('close', function () {
      editingId = null
    })
  }

  function renderList() {
    var list = current()
    var host = sheet.querySelector('[data-list]')
    if (!list.length) {
      host.innerHTML = '<p class="empty bm-empty">' + esc(T('app.noBookmarks')) + '</p>'
      return
    }
    host.innerHTML = list
      .map(function (b) {
        var time = fmt(b.positionMs)
        if (b.id === editingId) {
          return (
            '<form class="list-row bm-row" data-rename="' + esc(b.id) + '">' +
            '<input class="input" maxlength="60" data-rename-input value="' + esc(b.name || '') + '" placeholder="' + esc(T('app.bookmarkNameHint')) + '" aria-label="' + esc(T('app.bookmarkName')) + '" />' +
            '<button class="btn btn--small" type="button" data-cancel>' + esc(T('app.cancel')) + '</button>' +
            '<button class="btn btn--small btn--primary" type="submit">' + esc(T('app.save')) + '</button>' +
            '</form>'
          )
        }
        return (
          '<div class="list-row bm-row">' +
          '<button class="bm-main" type="button" data-seek="' + esc(b.id) + '">' +
          '<span class="bm-icon" aria-hidden="true">' + icon('bookmark') + '</span>' +
          '<span class="list-row-main"><span class="list-row-title">' + esc(b.name || time) + '</span>' +
          '<span class="list-row-sub"><bdi>' + esc(time) + '</bdi></span></span>' +
          '</button>' +
          '<button class="btn btn--small" type="button" data-edit="' + esc(b.id) + '" title="' + esc(T('app.bookmarkName')) + '" aria-label="' + esc(T('app.bookmarkName')) + '">' + icon('pencil') + '</button>' +
          '<button class="btn btn--small btn--danger" type="button" data-delete="' + esc(b.id) + '" title="' + esc(T('app.delete')) + '" aria-label="' + esc(T('app.delete')) + '">' + icon('trash') + '</button>' +
          '</div>'
        )
      })
      .join('')
    var input = host.querySelector('[data-rename-input]')
    if (input) {
      input.focus()
      input.select()
    }
  }

  function find(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return i
    return -1
  }

  function onClick(e) {
    if (e.target === sheet || e.target.closest('[data-close]')) return sheet.close()
    var t
    if ((t = e.target.closest('[data-seek]'))) {
      var list = load()
      var i = find(list, t.getAttribute('data-seek'))
      if (i !== -1) Room.seekTo(list[i].positionMs / 1000)
      sheet.close()
    } else if ((t = e.target.closest('[data-edit]'))) {
      editingId = t.getAttribute('data-edit')
      renderList()
    } else if ((t = e.target.closest('[data-delete]'))) {
      var l = load()
      var j = find(l, t.getAttribute('data-delete'))
      if (j !== -1) l.splice(j, 1)
      store(l)
    } else if (e.target.closest('[data-cancel]')) {
      editingId = null
      renderList()
    }
  }

  function onSubmit(e) {
    e.preventDefault()
    var form = e.target
    if (form.hasAttribute('data-add')) {
      var nameInput = form.querySelector('[data-name]')
      var name = nameInput.value.trim()
      var list = load()
      list.unshift({
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        positionMs: Math.round(Room.currentTime() * 1000),
      })
      if (Room.episodeId) list[0].episodeId = Room.episodeId
      if (name) list[0].name = name.slice(0, 60)
      nameInput.value = ''
      store(list)
      toast(T('app.bookmarkSaved'))
    } else if (form.hasAttribute('data-rename')) {
      var l = load()
      var i = find(l, form.getAttribute('data-rename'))
      if (i !== -1) {
        var v = form.querySelector('[data-rename-input]').value.trim()
        if (v) l[i].name = v.slice(0, 60)
        else delete l[i].name
      }
      editingId = null
      store(l)
    }
  }

  function open() {
    if (!sheet) build()
    // Open in whichever document holds the player (it may be in a PiP window).
    var doc = Room.player.ownerDocument || document
    if (sheet.ownerDocument !== doc || !sheet.isConnected) doc.body.appendChild(sheet)
    editingId = null
    renderList()
    try {
      sheet.showModal()
    } catch (e) {
      sheet.setAttribute('open', '')
    }
  }

  btn.addEventListener('click', function (e) {
    e.stopPropagation()
    open()
  })
})()
