/*
 * Soundboard library page (/memes) — every clip in the shared library.
 * Tapping a clip plays it on this device only (never in a room), like the
 * app's Settings → Soundboard. Uses window.MemeKit from room_memes.js.
 */
;(function () {
  'use strict'

  var kit = window.MemeKit
  var listEl = document.getElementById('memesList')
  var addBtn = document.getElementById('memesAddBtn')
  if (!kit || !listEl) return

  function kb(bytes) {
    return Math.max(1, Math.ceil((Number(bytes) || 0) / 1024)) + ' KB'
  }

  function render(memes) {
    if (!kit.loaded()) return
    if (!memes.length) {
      listEl.innerHTML = '<div class="empty">' + esc(T('app.noMemes')) + '</div>'
      return
    }
    listEl.innerHTML = memes
      .map(function (m) {
        return (
          '<div class="list-row" role="button" tabindex="0" data-meme="' + m.id + '">' +
          '<span class="memes-play" aria-hidden="true">' + icon('play') + '</span>' +
          '<div class="list-row-main"><div class="list-row-title">' + esc(m.name) + '</div>' +
          '<div class="list-row-sub" dir="ltr">' + esc(kit.durationLabel(m.durationMs)) + ' · ' + esc(kb(m.fileSize)) + '</div></div>' +
          '</div>'
        )
      })
      .join('')
  }

  function playRow(row) {
    if (!row) return
    var id = row.getAttribute('data-meme')
    row.classList.add('is-playing')
    var m = kit.byId(id)
    setTimeout(function () {
      row.classList.remove('is-playing')
    }, Math.max(400, (m && m.durationMs) || 600))
    kit.play(id) // local only — nothing is sent to any room
  }

  listEl.addEventListener('click', function (e) {
    playRow(e.target.closest('[data-meme]'))
  })
  listEl.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    playRow(e.target.closest('[data-meme]'))
  })
  if (addBtn) addBtn.addEventListener('click', kit.openAddDialog)

  kit.onChange(render)
  kit.refresh(true).catch(function (err) {
    listEl.innerHTML = '<div class="empty">' + esc(errText(err)) + '</div>'
  })

  if (window.io) kit.attachSocket(io({ auth: { token: window.WS_TOKEN || '' } }))
})()
