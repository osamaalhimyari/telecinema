/*
 * Operations panel — the app's OperationsButton + sheet: this browser's server
 * transfers (link / magnet downloads, torrent rooms) from GET /api/operations
 * (keyed by the x-device-id that api() sends), plus uploads running on this
 * page (reported by create_room.js through window.WPOps).
 *
 * The button sits in the top navigation (#opsSlot) and is hidden while there
 * is nothing to show. Polls every 3 s while something is active, every 15 s
 * while only finished items are listed, and stops when the list is empty.
 */
;(function () {
  'use strict'

  var FAST = 3000
  var IDLE = 15000
  var DISMISS_KEY = 'wp_ops_dismissed'

  var server = []
  var local = {} // id → op (uploads on this page)
  var localAbort = {} // id → function that aborts the upload
  var timer = null
  var polling = false
  var stopped = false
  var slot = null
  var sheet = null

  function readDismissed() {
    try {
      return JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]')
    } catch (e) {
      return []
    }
  }
  function writeDismissed(list) {
    try {
      localStorage.setItem(DISMISS_KEY, JSON.stringify(list.slice(-100)))
    } catch (e) {}
  }

  function isActive(op) {
    return op.status !== 'done' && op.status !== 'error'
  }

  function merged() {
    var dismissed = readDismissed()
    var out = []
    for (var id in local) out.push(local[id])
    server.forEach(function (op) {
      if (dismissed.indexOf(op.id) < 0) out.push(op)
    })
    return out
  }

  /* ---- Text ---------------------------------------------------------------- */

  function kindLabel(kind) {
    if (kind === 'torrent') return T('app.operationKindTorrent')
    if (kind === 'magnet-download') return T('app.operationKindMagnet')
    if (kind === 'upload') return T('app.operationKindUpload')
    return T('app.operationKindDownload')
  }

  function kindIcon(kind) {
    if (kind === 'upload') return icon('upload')
    if (kind === 'torrent') return icon('magnet')
    return icon('download')
  }

  function fmtBytes(bytes) {
    if (bytes < 1024) return bytes + ' B'
    var units = ['KB', 'MB', 'GB', 'TB']
    var size = bytes / 1024
    var i = 0
    while (size >= 1024 && i < units.length - 1) {
      size /= 1024
      i++
    }
    return size.toFixed(size >= 10 ? 0 : 1) + ' ' + units[i]
  }

  /** A server error key (`torrent_timeout`) → its app text when there is one. */
  function errorText(error) {
    if (!error) return T('app.errorUnknown')
    var key = 'app.' + String(error).replace(/_([a-z])/g, function (_, c) {
      return c.toUpperCase()
    })
    return window.I18N && window.I18N[key] ? window.I18N[key] : String(error)
  }

  function subtitle(op) {
    if (op.status === 'error') return errorText(op.error)
    if (op.status === 'done') return T('app.operationDone')
    var kind = kindLabel(op.kind)
    if (typeof op.percent === 'number') return kind + ' · ' + op.percent + '%'
    if (op.bytesDownloaded > 0) return kind + ' · ' + fmtBytes(op.bytesDownloaded)
    return kind
  }

  /* ---- Rendering ----------------------------------------------------------- */

  function injectStyles() {
    if (document.getElementById('opsStyles')) return
    var css =
      '.ops-btn{position:relative}' +
      '.ops-badge{position:absolute;top:-6px;inset-inline-end:-6px;min-width:18px;height:18px;padding:0 5px;border-radius:999px;' +
      'background:var(--accent);color:#06201d;font-size:.7rem;font-weight:700;line-height:18px;text-align:center}' +
      '.ops-spin{display:inline-flex;animation:uiSpin 1.2s linear infinite}' +
      '.ops-bar{height:4px;border-radius:4px;background:var(--surface-2);overflow:hidden;margin:6px 0 4px}' +
      '.ops-bar>span{display:block;height:100%;background:var(--accent);transition:width .3s}' +
      '.ops-bar.is-indeterminate>span{width:35%;animation:opsSlide 1.2s ease-in-out infinite}' +
      '@keyframes opsSlide{0%{transform:translateX(-110%)}100%{transform:translateX(320%)}}' +
      '[dir=rtl] .ops-bar.is-indeterminate>span{animation-name:opsSlideRtl}' +
      '@keyframes opsSlideRtl{0%{transform:translateX(110%)}100%{transform:translateX(-320%)}}' +
      '.ops-sub{font-size:.85rem;color:var(--text-dim)}' +
      '.ops-sub.is-error{color:var(--danger)}.ops-sub.is-done{color:var(--accent)}' +
      '.ops-icon{width:28px;text-align:center;font-size:1.1rem}' +
      '#opsSheet{margin:auto}#opsSheet [hidden]{display:none}' +
      '#opsSheet .list-row{padding:10px 4px}'
    var style = document.createElement('style')
    style.id = 'opsStyles'
    style.textContent = css
    document.head.appendChild(style)
  }

  function renderButton() {
    if (!slot) return
    var ops = merged()
    if (!ops.length) {
      slot.innerHTML = ''
      if (sheet && sheet.open) renderSheet()
      return
    }
    var active = ops.filter(isActive).length
    slot.innerHTML =
      '<button class="topnav-icon ops-btn" type="button" title="' + esc(T('app.operationsTitle')) + '" aria-label="' + esc(T('app.operationsTitle')) + '">' +
      (active ? '<span class="ops-spin">' + icon('refresh') + '</span>' : icon('cloud')) +
      (active ? '<span class="ops-badge">' + active + '</span>' : '') +
      '</button>'
    slot.firstChild.addEventListener('click', openSheet)
    if (sheet && sheet.open) renderSheet()
  }

  function ensureSheet() {
    if (sheet) return sheet
    sheet = document.createElement('dialog')
    sheet.className = 'sheet'
    sheet.id = 'opsSheet'
    sheet.innerHTML =
      '<div class="sheet-head"><h2>' + esc(T('app.operationsTitle')) + '</h2>' +
      '<button class="btn btn--small" type="button" data-ops-clear hidden>' + esc(T('app.operationsClearFinished')) + '</button>' +
      '<button class="btn btn--small" type="button" data-ops-close aria-label="' + esc(T('app.close')) + '" title="' + esc(T('app.close')) + '">' + icon('x') + '</button></div>' +
      '<div class="sheet-body"><div class="list" id="opsList"></div></div>'
    document.body.appendChild(sheet)
    sheet.addEventListener('click', function (e) {
      if (e.target === sheet) return sheet.close() // backdrop
      var btn = e.target.closest && e.target.closest('button')
      if (!btn) return
      if (btn.hasAttribute('data-ops-close')) return sheet.close()
      if (btn.hasAttribute('data-ops-clear')) return clearFinished()
      var cancelId = btn.getAttribute('data-ops-cancel')
      if (cancelId) return cancel(cancelId)
      var dismissId = btn.getAttribute('data-ops-dismiss')
      if (dismissId) return dismiss(dismissId)
    })
    return sheet
  }

  function renderSheet() {
    var list = document.getElementById('opsList')
    if (!list) return
    var ops = merged()
    sheet.querySelector('[data-ops-clear]').hidden = !ops.some(function (o) {
      return !isActive(o)
    })
    if (!ops.length) {
      list.innerHTML = '<p class="empty">' + esc(T('app.operationsEmpty')) + '</p>'
      return
    }
    list.innerHTML = ops
      .map(function (op) {
        var active = isActive(op)
        var bar = ''
        if (active) {
          bar =
            typeof op.percent === 'number'
              ? '<div class="ops-bar"><span style="width:' + Math.max(0, Math.min(100, op.percent)) + '%"></span></div>'
              : '<div class="ops-bar is-indeterminate"><span></span></div>'
        }
        var cls = op.status === 'error' ? ' is-error' : op.status === 'done' ? ' is-done' : ''
        var action = active
          ? '<button class="btn btn--small" type="button" data-ops-cancel="' + esc(op.id) + '" title="' + esc(T('app.cancel')) + '">' + esc(T('app.cancel')) + '</button>'
          : '<button class="btn btn--small" type="button" data-ops-dismiss="' + esc(op.id) + '" title="' + esc(T('app.close')) + '" aria-label="' + esc(T('app.close')) + '">' + icon('x') + '</button>'
        return (
          '<div class="list-row"><span class="ops-icon">' + kindIcon(op.kind) + '</span>' +
          '<div class="list-row-main"><div class="list-row-title">' + esc(op.name || kindLabel(op.kind)) + '</div>' +
          bar + '<div class="ops-sub' + cls + '">' + esc(subtitle(op)) + '</div></div>' + action + '</div>'
        )
      })
      .join('')
  }

  function openSheet() {
    ensureSheet()
    renderSheet()
    if (!sheet.open) sheet.showModal()
    refresh()
  }

  /* ---- Polling ------------------------------------------------------------- */

  function schedule() {
    clearTimeout(timer)
    timer = null
    if (stopped) return
    var ops = merged()
    if (!server.length && !Object.keys(local).length) return // idle: wait for refresh()
    timer = setTimeout(poll, ops.some(isActive) ? FAST : IDLE)
  }

  function poll() {
    if (polling || stopped) return Promise.resolve()
    polling = true
    return api('GET', '/api/operations')
      .then(function (d) {
        server = (d && d.operations) || []
        // Forget dismissed ids the server no longer lists.
        var ids = server.map(function (o) {
          return o.id
        })
        writeDismissed(
          readDismissed().filter(function (id) {
            return ids.indexOf(id) >= 0
          })
        )
        renderButton()
      })
      .catch(function (err) {
        if (err && (err.status === 401 || err.status === 403)) stopped = true
      })
      .then(function () {
        polling = false
        schedule()
      })
  }

  /** Poll now (after a transfer was started) and keep polling while needed. */
  function refresh() {
    return poll()
  }

  /* ---- Actions ------------------------------------------------------------- */

  function cancel(id) {
    if (local[id]) {
      var abort = localAbort[id]
      delete localAbort[id]
      if (abort) abort()
      local[id].status = 'error'
      local[id].error = 'operation_canceled'
      renderButton()
      return
    }
    api('POST', '/api/rooms/download/' + encodeURIComponent(id) + '/cancel')
      .catch(function () {
        /* the next poll shows the real state */
      })
      .then(poll)
  }

  function dismiss(id) {
    if (local[id]) {
      delete local[id]
      delete localAbort[id]
    } else {
      var list = readDismissed()
      if (list.indexOf(id) < 0) list.push(id)
      writeDismissed(list)
    }
    renderButton()
    schedule()
  }

  function clearFinished() {
    for (var id in local) if (!isActive(local[id])) delete local[id]
    var list = readDismissed()
    server.forEach(function (op) {
      if (!isActive(op) && list.indexOf(op.id) < 0) list.push(op.id)
    })
    writeDismissed(list)
    renderButton()
    schedule()
  }

  /* ---- Uploads on this page (create_room.js) --------------------------------- */

  window.WPOps = {
    refresh: refresh,
    /** Registers an upload; `abort` is called when the user cancels it. */
    beginUpload: function (id, name, abort) {
      local[id] = { id: id, kind: 'upload', name: name, status: 'downloading', percent: 0, bytesDownloaded: 0 }
      localAbort[id] = abort
      renderButton()
      schedule()
    },
    updateUpload: function (id, sent, total) {
      var op = local[id]
      if (!op || !isActive(op)) return
      op.bytesDownloaded = sent
      op.totalBytes = total
      op.percent = total > 0 ? Math.min(100, Math.floor((sent / total) * 100)) : null
      renderButton()
    },
    finishUpload: function (id) {
      var op = local[id]
      if (!op) return
      delete localAbort[id]
      op.status = 'done'
      op.percent = 100
      renderButton()
    },
    failUpload: function (id, error) {
      var op = local[id]
      if (!op || !isActive(op)) return
      delete localAbort[id]
      op.status = 'error'
      op.error = error
      renderButton()
    },
  }

  document.addEventListener('DOMContentLoaded', function () {
    slot = document.getElementById('opsSlot')
    // Signed out: there are no transfers to show.
    if (!slot || !document.querySelector('.topnav-user')) {
      slot = null
      stopped = true
      return
    }
    injectStyles()
    renderButton()
    poll()
  })
})()
