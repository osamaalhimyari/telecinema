/*
 * Delete the room's video but keep the room (the host, or a member with the
 * "edit" privilege; room.js shows the button). DELETE /api/rooms/:slug/video.
 * A series room lists its episodes to choose from; the one playing moves the
 * room to the next episode, the last one makes the room empty (everyone then
 * reloads into "No video yet").
 */
;(function () {
  'use strict'

  var btn = document.getElementById('deleteVideoBtn')
  var sheet = document.getElementById('deleteVideoSheet')
  if (!btn || !sheet || !window.api) return
  var slug = window.ROOM_SLUG
  var base = '/api/rooms/' + encodeURIComponent(slug)
  var hint = document.getElementById('dvHint')
  var list = document.getElementById('dvList')
  var errorEl = document.getElementById('dvError')
  var confirmBtn = document.getElementById('dvConfirm')
  var episodes = []
  var chosen = null
  var busy = false

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }

  function render() {
    errorEl.hidden = true
    if (episodes.length > 1) {
      hint.textContent = T('room.deleteVideoChoose')
      list.hidden = false
      list.innerHTML = episodes
        .map(function (ep) {
          var sub = ep.isCurrent ? T('room.deleteVideoCurrent') : ''
          return (
            '<label class="list-row ep-row' + (ep.isCurrent ? ' is-current' : '') + '">' +
            '<input type="radio" name="dvEpisode" value="' + ep.id + '"' + (chosen === ep.id ? ' checked' : '') + ' />' +
            '<span class="ep-num">' + ep.position + '</span>' +
            '<div class="list-row-main"><div class="list-row-title" dir="auto">' + esc(ep.title) + '</div>' +
            (sub ? '<div class="list-row-sub">' + esc(sub) + '</div>' : '') + '</div></label>'
          )
        })
        .join('')
      confirmBtn.disabled = chosen === null
    } else {
      hint.textContent = T('room.deleteVideoHint')
      list.hidden = true
      confirmBtn.disabled = false
    }
  }

  btn.addEventListener('click', function () {
    chosen = null
    episodes = []
    hint.textContent = ''
    list.hidden = true
    confirmBtn.disabled = true
    sheet.showModal()
    api('GET', base + '/episodes').then(
      function (d) {
        episodes = (d && Array.isArray(d.items) ? d.items : []).slice().sort(function (a, b) {
          return a.position - b.position
        })
        render()
      },
      function () {
        episodes = []
        render()
      }
    )
  })

  list.addEventListener('change', function (e) {
    if (e.target && e.target.name === 'dvEpisode') {
      chosen = Number(e.target.value)
      confirmBtn.disabled = false
    }
  })

  sheet.addEventListener('click', function (e) {
    if (e.target === sheet || (e.target.closest && e.target.closest('[data-close]'))) sheet.close()
  })

  confirmBtn.addEventListener('click', function () {
    if (busy) return
    busy = true
    confirmBtn.disabled = true
    var url = base + '/video' + (episodes.length > 1 && chosen ? '?episodeId=' + chosen : '')
    api('DELETE', url).then(
      function () {
        if (window.toast) window.toast(T('room.videoDeleted'))
        // The socket updates every viewer; reload here so the host's page matches.
        setTimeout(function () {
          location.reload()
        }, 600)
      },
      function (err) {
        busy = false
        confirmBtn.disabled = false
        errorEl.textContent = window.errText(err)
        errorEl.hidden = false
      }
    )
  })
})()
