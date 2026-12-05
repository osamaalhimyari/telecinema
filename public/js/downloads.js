/*
 * Downloads page — the app's "Cached videos" screen: every room video saved
 * on this browser (Origin Private File System), the storage they use, and
 * delete / delete all. The store itself lives in room_downloads.js.
 */
;(function () {
  'use strict'

  var D = window.WPDownloads
  var listEl = document.getElementById('dlList')
  var emptyEl = document.getElementById('dlEmpty')
  var unsupportedEl = document.getElementById('dlUnsupported')
  var usageCard = document.getElementById('usageCard')
  var usageText = document.getElementById('usageText')
  var tabNote = document.getElementById('tabNote')
  var deleteAllBtn = document.getElementById('deleteAllBtn')
  var sheet = document.getElementById('confirmSheet')
  var confirmTitle = document.getElementById('confirmTitle')
  var confirmText = document.getElementById('confirmText')
  var confirmOk = document.getElementById('confirmOk')
  var pendingAction = null

  if (!D || !D.supported) {
    unsupportedEl.hidden = false
    return
  }

  var hb = D.humanBytes

  /** `hidden` loses to the .btn / .card display rules, so toggle display. */
  function show(el, on) {
    el.hidden = !on
    el.style.display = on ? '' : 'none'
  }

  function pct(e) {
    return e.total ? Math.min(100, Math.round((e.saved / e.total) * 100)) : 0
  }
  function subText(e) {
    switch (e.status) {
      case 'done':
        return T('app.savedOffline') + ' · ' + hb(e.total || e.saved)
      case 'downloading':
        return T('app.downloadingVideo') + ' ' + pct(e) + '% · ' + T('room.dlProgress', { saved: hb(e.saved), total: hb(e.total) })
      case 'paused':
        return T('app.downloadPaused') + ' · ' + pct(e) + '% · ' + T('room.dlProgress', { saved: hb(e.saved), total: hb(e.total) })
      default:
        return T('app.downloadFailed')
    }
  }

  function render() {
    var items = D.list()
    show(emptyEl, items.length === 0)
    show(listEl, items.length > 0)
    show(deleteAllBtn, items.length > 0)
    show(usageCard, items.length > 0)
    show(
      tabNote,
      items.some(function (e) {
        return e.status !== 'done'
      })
    )
    listEl.innerHTML = items
      .map(function (e) {
        var done = e.status === 'done'
        return (
          '<div class="list-row dl-row">' +
          '<span class="dl-row-icon" aria-hidden="true">' + (done ? '✓' : e.status === 'error' ? '!' : '⬇') + '</span>' +
          '<div class="list-row-main">' +
          '<div class="list-row-title">' + esc(e.name || e.slug) + '</div>' +
          '<div class="list-row-sub dl-row-sub' + (e.status === 'error' ? ' is-error' : '') + '">' + esc(subText(e)) + '</div>' +
          (done ? '' : '<div class="dl-bar"><div class="dl-bar-fill" style="width:' + pct(e) + '%"></div></div>') +
          '</div>' +
          '<div class="dl-row-actions">' +
          '<a class="btn btn--small" href="/room/' + encodeURIComponent(e.slug) + '">' + esc(T('room.dlOpenRoom')) + '</a>' +
          '<button class="btn btn--small btn--danger" type="button" data-delete="' + esc(e.slug) + '" title="' + esc(T('app.deleteDownload')) + '" aria-label="' + esc(T('app.deleteDownload')) + '">✕</button>' +
          '</div>' +
          '</div>'
        )
      })
      .join('')
    D.usage().then(function (bytes) {
      usageText.textContent = hb(bytes)
    })
  }

  function ask(title, text, action) {
    confirmTitle.textContent = title
    confirmText.textContent = text
    pendingAction = action
    sheet.showModal()
  }

  listEl.addEventListener('click', function (e) {
    var b = e.target.closest('[data-delete]')
    if (!b) return
    var slug = b.getAttribute('data-delete')
    ask(T('app.deleteDownload'), T('app.deleteDownloadConfirm'), function () {
      return D.remove(slug)
    })
  })
  deleteAllBtn.addEventListener('click', function () {
    ask(T('app.deleteAll'), T('app.deleteAllConfirm'), function () {
      return D.removeAll()
    })
  })
  confirmOk.addEventListener('click', function () {
    var action = pendingAction
    pendingAction = null
    sheet.close()
    if (action)
      action()
        .catch(function () {
          toast(T('app.downloadFailed'), 'error')
        })
        .then(render)
  })
  sheet.addEventListener('click', function (e) {
    if (e.target === sheet || e.target.closest('[data-close]')) sheet.close()
  })

  D.onChange(render)
  render()
  // Downloads running in a room tab report progress through localStorage.
  setInterval(function () {
    if (D.list().some(function (e) { return e.status === 'downloading' })) render()
  }, 1500)
})()
