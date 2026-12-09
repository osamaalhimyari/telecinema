/* ==========================================================================
   Picture-in-picture with chat and reactions (Document Picture-in-Picture,
   Chrome / Edge): the whole player — video, controls, chat panel, reaction
   tray, floating reactions and chat flyovers — moves into a small always-on-
   top window, and moves back when that window closes. Browsers without the
   API keep the plain video PiP (room.js falls back when this returns false).

   The move happens under the room's sync guard, so relocating the <video>
   never broadcasts a play/pause/seek to the room.
   ========================================================================== */
;(function () {
  'use strict'

  var Room = window.Room
  if (!Room || !Room.video || !Room.player) return
  if (!('documentPictureInPicture' in window)) return

  var player = Room.player
  var video = Room.video
  var pipWin = null
  var placeholder = null
  var pipBtn = document.getElementById('pipBtn')

  function copyStyles(target) {
    document.querySelectorAll('link[rel="stylesheet"], style').forEach(function (node) {
      if (node.tagName === 'LINK') {
        var link = target.document.createElement('link')
        link.rel = 'stylesheet'
        link.href = node.href
        target.document.head.appendChild(link)
      } else {
        var style = target.document.createElement('style')
        style.textContent = node.textContent
        target.document.head.appendChild(style)
      }
    })
  }

  /*
   * Moving a <video> to another document makes it fire pause / seeked a
   * moment later — after room.js's short sync guard has already dropped. For
   * a short window after a move, this viewer's play/pause/seek controls are
   * therefore held back from the room (only this device was affected).
   */
  var quietUntil = 0
  var socket = Room.socket
  var rawEmit = socket.emit
  socket.emit = function (event, payload) {
    if (
      event === 'control' &&
      Date.now() < quietUntil &&
      payload &&
      (payload.action === 'play' || payload.action === 'pause' || payload.action === 'seek')
    ) {
      return socket
    }
    return rawEmit.apply(socket, arguments)
  }

  /**
   * Restores the play state and position this viewer had just before the
   * move (they were in step with the room then), quietly. Room syncs that
   * arrive meanwhile are applied by room.js as usual.
   */
  function realign(state) {
    quietUntil = Date.now() + 1200
    Room.withSyncGuard(function () {
      var t = state.time + (state.playing ? (Date.now() - state.at) / 1000 * (video.playbackRate || 1) : 0)
      if (Math.abs((video.currentTime || 0) - t) > 0.75) video.currentTime = Math.max(0, t)
      if (state.playing && video.paused) {
        var p = video.play()
        if (p && p.catch) p.catch(function () {})
      } else if (!state.playing && !video.paused) {
        video.pause()
      }
    })
  }

  /** Moves the player into [parent] without telling the room anything. */
  function movePlayer(parent, before) {
    var state = { playing: !video.paused, time: video.currentTime || 0, at: Date.now() }
    quietUntil = Date.now() + 1500
    Room.withSyncGuard(function () {
      if (before) parent.insertBefore(player, before)
      else parent.appendChild(player)
    })
    var sync0 = Room.lastSync()
    setTimeout(function () {
      // A room sync that landed meanwhile is newer than our snapshot.
      if (Room.lastSync() === sync0) realign(state)
    }, 400)
  }

  function restore() {
    if (!placeholder) return
    movePlayer(placeholder.parentNode, placeholder)
    placeholder.remove()
    placeholder = null
    pipWin = null
    Room.pipWindow = null
    if (pipBtn) pipBtn.classList.remove('is-active')
  }

  Room.openDocumentPip = function () {
    if (pipWin) {
      // Second press closes the PiP window (pagehide moves the player back).
      pipWin.close()
      return true
    }
    try {
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function () {})
    } catch (e) {}

    var rect = player.getBoundingClientRect()
    var width = Math.max(420, Math.min(720, Math.round(rect.width * 0.6) || 640))
    var height = Math.round(width * 0.62)
    window.documentPictureInPicture
      .requestWindow({ width: width, height: height })
      .then(function (win) {
        pipWin = win
        Room.pipWindow = win
        var root = win.document.documentElement
        ;['lang', 'dir', 'data-theme'].forEach(function (a) {
          var v = document.documentElement.getAttribute(a)
          if (v) root.setAttribute(a, v)
        })
        win.document.title = document.title
        copyStyles(win)
        win.document.body.className = 'page-room pip-body'

        placeholder = document.createElement('div')
        placeholder.className = 'pip-placeholder'
        placeholder.innerHTML =
          '<span>' + icon('pip') + ' ' + esc(T('room.pipActive')) + '</span>' +
          '<button class="btn" type="button">' + esc(T('room.pipBack')) + '</button>'
        placeholder.querySelector('button').addEventListener('click', function () {
          if (pipWin) pipWin.close()
        })
        player.parentNode.insertBefore(placeholder, player)
        movePlayer(win.document.body)
        if (pipBtn) pipBtn.classList.add('is-active')

        win.addEventListener('pagehide', restore)
      })
      .catch(function () {
        // Not allowed here (no user activation, policy…) — plain video PiP.
        try {
          if (video.requestPictureInPicture) video.requestPictureInPicture().catch(function () {})
        } catch (e) {}
      })
    return true
  }

  // Leaving the page with the PiP window open: close it too.
  window.addEventListener('pagehide', function () {
    if (pipWin) pipWin.close()
  })
})()
