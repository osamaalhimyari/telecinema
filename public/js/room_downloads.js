/* ==========================================================================
   Offline downloads — the web twin of the app's video cache.
   --------------------------------------------------------------------------
   Saves a room's video file into this browser's Origin Private File System
   (one file per room, `video-<slug>`) so it can be played from the device
   while the room stays in sync. A small index in localStorage (`wp_downloads`)
   keeps each entry's name, size, progress and status.

   Bytes are fetched with `Range: bytes=<saved>-` and appended by a small
   Worker through `createSyncAccessHandle()` (in-place writes, so pause /
   resume continue from the bytes already on disk). Downloads run only while
   the tab is open; a closed tab leaves the entry "paused".

     window.WPDownloads   shared store (used by the room and /downloads)
     room button          rendered into #downloadSlot when window.Room exists
   ========================================================================== */
;(function () {
  'use strict'

  var INDEX_KEY = 'wp_downloads'
  var PREFIX = 'video-'
  /** Bytes handed to the writer at a time. */
  var FLUSH_BYTES = 1024 * 1024
  /** How often the index is written while a download runs (ms). */
  var SAVE_EVERY_MS = 800
  /** An index entry marked "downloading" that hasn't moved for this long belongs to a closed tab. */
  var STALE_MS = 6000

  var supported =
    !!(navigator.storage && navigator.storage.getDirectory) &&
    typeof Worker !== 'undefined' &&
    typeof window.FileSystemFileHandle !== 'undefined' &&
    // createSyncAccessHandle() only exists inside workers; Safari < 15.2 and
    // old Firefox lack OPFS entirely.
    typeof window.FileSystemFileHandle.prototype.getFile === 'function'

  /* ---- Index (localStorage) ----------------------------------------------- */

  function readIndex() {
    try {
      var v = JSON.parse(localStorage.getItem(INDEX_KEY) || '{}')
      return v && typeof v === 'object' ? v : {}
    } catch (e) {
      return {}
    }
  }
  function writeIndex(idx) {
    try {
      localStorage.setItem(INDEX_KEY, JSON.stringify(idx))
    } catch (e) {}
  }
  function putEntry(entry) {
    var idx = readIndex()
    entry.updatedAt = Date.now()
    idx[entry.slug] = entry
    writeIndex(idx)
  }
  function dropEntry(slug) {
    var idx = readIndex()
    delete idx[slug]
    writeIndex(idx)
  }

  /** In-memory jobs of THIS tab, by slug. */
  var jobs = {}
  var listeners = []

  function notify(slug) {
    listeners.forEach(function (fn) {
      try {
        fn(slug)
      } catch (e) {}
    })
  }

  /** The entry for a room, with a "downloading" left by a closed tab read as paused. */
  function get(slug) {
    var e = readIndex()[slug]
    if (!e) return null
    if (e.status === 'downloading' && !jobs[slug] && Date.now() - (e.updatedAt || 0) > STALE_MS) {
      e.status = 'paused'
    }
    return e
  }
  function list() {
    var idx = readIndex()
    return Object.keys(idx)
      .map(get)
      .filter(Boolean)
      .sort(function (a, b) {
        return (b.createdAt || 0) - (a.createdAt || 0)
      })
  }

  /* ---- OPFS --------------------------------------------------------------- */

  function dir() {
    return navigator.storage.getDirectory()
  }
  function fileName(slug) {
    return PREFIX + String(slug).replace(/[^A-Za-z0-9_-]/g, '_')
  }
  function fileFor(slug) {
    return dir()
      .then(function (d) {
        return d.getFileHandle(fileName(slug))
      })
      .then(function (h) {
        return h.getFile()
      })
  }
  function removeFile(slug) {
    return dir().then(function (d) {
      return d.removeEntry(fileName(slug)).catch(function (err) {
        if (err && err.name === 'NotFoundError') return
        throw err
      })
    })
  }

  /** Bytes used by every saved video. */
  function usage() {
    if (!supported) return Promise.resolve(0)
    return dir().then(function (d) {
      var total = 0
      var it = d.values()
      function step() {
        return it.next().then(function (r) {
          if (r.done) return total
          var h = r.value
          if (h.kind !== 'file' || h.name.indexOf(PREFIX) !== 0) return step()
          return h.getFile().then(function (f) {
            total += f.size
            return step()
          })
        })
      }
      return step()
    })
  }

  /* ---- Writer worker ------------------------------------------------------ */

  var WORKER_SRC = [
    'var handle = null;',
    'onmessage = async function (e) {',
    '  var m = e.data;',
    '  try {',
    '    if (m.cmd === "open") {',
    '      var d = await navigator.storage.getDirectory();',
    '      var fh = await d.getFileHandle(m.name, { create: true });',
    '      handle = await fh.createSyncAccessHandle();',
    '      if (m.truncate) handle.truncate(0);',
    '      postMessage({ id: m.id, size: handle.getSize() });',
    '    } else if (m.cmd === "write") {',
    '      handle.write(new Uint8Array(m.buf), { at: m.at });',
    '      handle.flush();',
    '      postMessage({ id: m.id, size: handle.getSize() });',
    '    } else if (m.cmd === "truncate") {',
    '      handle.truncate(m.size); handle.flush();',
    '      postMessage({ id: m.id, size: handle.getSize() });',
    '    } else if (m.cmd === "close") {',
    '      if (handle) { handle.flush(); handle.close(); handle = null; }',
    '      postMessage({ id: m.id });',
    '    }',
    '  } catch (err) {',
    '    postMessage({ id: m.id, error: (err && err.name) || "Error" });',
    '  }',
    '};',
  ].join('\n')
  var workerUrl = null

  function Writer() {
    if (!workerUrl) workerUrl = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }))
    this.w = new Worker(workerUrl)
    this.seq = 0
    this.waiting = {}
    var self = this
    this.w.onmessage = function (e) {
      var cb = self.waiting[e.data.id]
      delete self.waiting[e.data.id]
      if (cb) cb(e.data)
    }
  }
  Writer.prototype.call = function (msg, transfer) {
    var self = this
    return new Promise(function (resolve, reject) {
      msg.id = ++self.seq
      self.waiting[msg.id] = function (r) {
        if (r.error) reject(new Error(r.error))
        else resolve(r)
      }
      self.w.postMessage(msg, transfer || [])
    })
  }
  Writer.prototype.end = function () {
    var self = this
    return this.call({ cmd: 'close' })
      .catch(function () {})
      .then(function () {
        self.w.terminate()
      })
  }

  /* ---- Download jobs ------------------------------------------------------ */

  /**
   * Starts (or resumes) saving `opts.url` for room `opts.slug`. Progress is
   * written to the index and announced through onChange listeners.
   */
  function start(opts) {
    var slug = opts.slug
    if (!supported || jobs[slug]) return
    var prev = get(slug) || {}
    if (prev.status === 'done') return
    var entry = {
      slug: slug,
      name: opts.name || prev.name || slug,
      roomType: opts.roomType || prev.roomType || '',
      url: opts.url || prev.url,
      total: prev.total || 0,
      saved: prev.saved || 0,
      status: 'downloading',
      createdAt: prev.createdAt || Date.now(),
    }
    if (!entry.url) return
    if (navigator.storage.persist) navigator.storage.persist().catch(function () {})

    var controller = new AbortController()
    var writer = new Writer()
    var job = { controller: controller, writer: writer, entry: entry, stopped: false }
    jobs[slug] = job
    putEntry(entry)
    notify(slug)

    var lastSave = 0
    function progress(force) {
      var now = Date.now()
      if (!force && now - lastSave < SAVE_EVERY_MS) return
      lastSave = now
      putEntry(entry)
      notify(slug)
    }

    function finish(status) {
      if (jobs[slug] !== job) return Promise.resolve()
      delete jobs[slug]
      return writer.end().then(function () {
        if (job.deleted) return
        entry.status = status
        putEntry(entry)
        notify(slug)
      })
    }

    writer
      .call({ cmd: 'open', name: fileName(slug) })
      .then(function (r) {
        // Resume from what is really on disk.
        entry.saved = r.size
        var headers = {}
        if (entry.saved > 0) headers.Range = 'bytes=' + entry.saved + '-'
        return fetch(entry.url, { credentials: 'same-origin', headers: headers, signal: controller.signal })
      })
      .then(function (res) {
        if (res.status === 416 && entry.total && entry.saved >= entry.total) return 'done'
        if (!res.ok || !res.body) throw new Error('http_' + res.status)
        var restart = Promise.resolve()
        if (res.status === 206) {
          var cr = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '')
          if (cr) entry.total = Number(cr[1])
        } else {
          // The server ignored the range: start over from byte 0.
          entry.total = Number(res.headers.get('content-length')) || 0
          if (entry.saved > 0) {
            entry.saved = 0
            restart = writer.call({ cmd: 'truncate', size: 0 })
          }
        }
        progress(true)
        return restart.then(function () {
          return pump(res.body.getReader())
        })
      })
      .then(function () {
        if (job.stopped) return
        if (entry.total && entry.saved < entry.total) throw new Error('short')
        if (!entry.total) entry.total = entry.saved
        return finish('done').then(function () {
          if (opts.onDone) opts.onDone()
        })
      })
      .catch(function (err) {
        if (job.stopped || (err && err.name === 'AbortError')) return finish('paused')
        return finish('error')
      })

    function pump(reader) {
      var parts = []
      var pending = 0
      function flush() {
        if (!pending) return Promise.resolve()
        var buf = new Uint8Array(pending)
        var off = 0
        parts.forEach(function (p) {
          buf.set(p, off)
          off += p.length
        })
        parts = []
        var at = entry.saved
        pending = 0
        return writer.call({ cmd: 'write', buf: buf.buffer, at: at }, [buf.buffer]).then(function (r) {
          entry.saved = r.size
          progress(false)
        })
      }
      function step() {
        return reader.read().then(function (r) {
          if (r.done) return flush()
          parts.push(r.value)
          pending += r.value.length
          if (pending >= FLUSH_BYTES) return flush().then(step)
          return step()
        })
      }
      return step()
    }
  }

  /** Stops a running download, keeping what is saved. */
  function pause(slug) {
    var job = jobs[slug]
    if (!job) return
    job.stopped = true
    job.controller.abort()
  }

  /** Removes the saved copy and its entry. */
  function remove(slug) {
    var job = jobs[slug]
    var wait = Promise.resolve()
    if (job) {
      job.stopped = true
      job.deleted = true
      job.controller.abort()
      delete jobs[slug]
      wait = job.writer.end()
    }
    return wait
      .then(function () {
        return supported ? removeFile(slug) : null
      })
      .then(function () {
        dropEntry(slug)
        notify(slug)
      })
  }

  function removeAll() {
    var slugs = Object.keys(readIndex()).concat(Object.keys(jobs))
    return Promise.all(
      slugs.map(function (s) {
        return remove(s).catch(function () {})
      })
    ).then(function () {
      if (!supported) return
      // Also sweep files that lost their index entry.
      return dir().then(function (d) {
        var names = []
        var it = d.values()
        function step() {
          return it.next().then(function (r) {
            if (r.done) return
            if (r.value.kind === 'file' && r.value.name.indexOf(PREFIX) === 0) names.push(r.value.name)
            return step()
          })
        }
        return step().then(function () {
          return Promise.all(
            names.map(function (n) {
              return d.removeEntry(n).catch(function () {})
            })
          )
        })
      })
    })
  }

  /** A blob: URL of the complete saved copy, or null. */
  function savedUrl(slug) {
    var e = get(slug)
    if (!supported || !e || e.status !== 'done') return Promise.resolve(null)
    return fileFor(slug)
      .then(function (f) {
        if (e.total && f.size !== e.total) return null
        return URL.createObjectURL(f)
      })
      .catch(function () {
        return null
      })
  }

  // A tab closing mid-download leaves the entry paused (it can't continue).
  window.addEventListener('pagehide', function () {
    Object.keys(jobs).forEach(function (slug) {
      var e = jobs[slug].entry
      e.status = 'paused'
      putEntry(e)
    })
  })
  // Keep other tabs (e.g. /downloads) in step.
  window.addEventListener('storage', function (e) {
    if (e.key === INDEX_KEY) notify(null)
  })

  function humanBytes(n) {
    n = Number(n) || 0
    var units = ['B', 'KB', 'MB', 'GB', 'TB']
    var i = 0
    while (n >= 1024 && i < units.length - 1) {
      n /= 1024
      i++
    }
    // Isolated left-to-right so "7.8 MB" reads correctly inside Arabic text.
    return '⁦' + (i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)) + ' ' + units[i] + '⁩'
  }

  var WPDownloads = (window.WPDownloads = {
    supported: supported,
    get: get,
    list: list,
    start: start,
    pause: pause,
    remove: remove,
    removeAll: removeAll,
    savedUrl: savedUrl,
    usage: usage,
    isActive: function (slug) {
      return !!jobs[slug]
    },
    onChange: function (fn) {
      listeners.push(fn)
    },
    humanBytes: humanBytes,
  })

  /* ======================================================================
     In-room button
     ====================================================================== */

  var Room = window.Room
  var slot = document.getElementById('downloadSlot')
  if (!Room || !slot) return
  var url = Room.streamUrl ? Room.streamUrl() : ''
  if (!url || !supported) {
    slot.hidden = true
    return
  }
  var slug = Room.slug

  var RING = 2 * Math.PI * 10
  var btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'ctrl-btn dl-btn'
  btn.innerHTML =
    '<svg class="dl-ring" viewBox="0 0 24 24" aria-hidden="true">' +
    '<circle class="dl-ring-track" cx="12" cy="12" r="10"></circle>' +
    '<circle class="dl-ring-fill" cx="12" cy="12" r="10" stroke-dasharray="' + RING + '" stroke-dashoffset="' + RING + '"></circle>' +
    '</svg><span class="dl-icon" aria-hidden="true">⬇</span>'
  slot.appendChild(btn)
  var ringFill = btn.querySelector('.dl-ring-fill')
  var icon = btn.querySelector('.dl-icon')

  // Details sheet (top layer, so it also shows over a fullscreen player).
  var sheet = document.createElement('dialog')
  sheet.className = 'sheet dl-sheet'
  sheet.innerHTML =
    '<div class="sheet-head"><h2>' + esc(T('app.downloadForOffline')) + '</h2>' +
    '<button class="btn btn--small" type="button" data-close aria-label="' + esc(T('app.close')) + '">✕</button></div>' +
    '<div class="sheet-body">' +
    '<div class="dl-sheet-name"></div>' +
    '<div class="dl-sheet-status"></div>' +
    '<div class="dl-bar"><div class="dl-bar-fill"></div></div>' +
    '<p class="dl-sheet-confirm" hidden>' + esc(T('app.deleteDownloadConfirm')) + '</p>' +
    '<p class="muted dl-sheet-note">' + esc(T('room.dlTabNote')) + '</p>' +
    '<a class="dl-sheet-link" href="/downloads">' + esc(T('room.dlAllDownloads')) + ' ' + (document.dir === 'rtl' ? '‹' : '›') + '</a>' +
    '</div>' +
    '<div class="sheet-foot">' +
    '<button class="btn btn--danger" type="button" data-act="delete">' + esc(T('app.deleteDownload')) + '</button>' +
    '<button class="btn btn--primary" type="button" data-act="main"></button>' +
    '</div>'
  document.body.appendChild(sheet)
  var sName = sheet.querySelector('.dl-sheet-name')
  var sStatus = sheet.querySelector('.dl-sheet-status')
  var sBarFill = sheet.querySelector('.dl-bar-fill')
  var sMain = sheet.querySelector('[data-act="main"]')
  var sDelete = sheet.querySelector('[data-act="delete"]')
  var sConfirm = sheet.querySelector('.dl-sheet-confirm')
  var confirmingDelete = false

  function statusOf(e) {
    if (!e) return null
    return e.status
  }
  function pct(e) {
    return e && e.total ? Math.min(1, e.saved / e.total) : 0
  }
  function statusText(e) {
    if (!e) return T('app.downloadForOffline')
    var sizes = e.total
      ? T('room.dlProgress', { saved: humanBytes(e.saved), total: humanBytes(e.total) })
      : humanBytes(e.saved)
    switch (e.status) {
      case 'done':
        return T('app.savedOffline') + ' · ' + humanBytes(e.total || e.saved)
      case 'downloading':
        return T('app.downloadingVideo') + ' ' + Math.round(pct(e) * 100) + '% · ' + sizes
      case 'paused':
        return T('app.downloadPaused') + ' · ' + Math.round(pct(e) * 100) + '% · ' + sizes
      default:
        return T('app.downloadFailed')
    }
  }

  function render() {
    var e = get(slug)
    var s = statusOf(e)
    btn.classList.remove('is-downloading', 'is-paused', 'is-done', 'is-error')
    if (s) btn.classList.add('is-' + s)
    var p = s === 'done' ? 1 : pct(e)
    ringFill.setAttribute('stroke-dashoffset', String(RING * (1 - p)))
    icon.textContent = s === 'done' ? '✓' : s === 'downloading' ? '❚❚' : s === 'error' ? '!' : '⬇'
    var label = statusText(e)
    btn.title = label
    btn.setAttribute('aria-label', label)

    sName.textContent = window.ROOM_NAME || slug
    sStatus.textContent = label
    sBarFill.style.width = Math.round(p * 100) + '%'
    sMain.style.display = s === 'done' ? 'none' : ''
    sMain.textContent =
      s === 'downloading' ? T('app.pause') : s === 'paused' ? T('app.resume') : s === 'error' ? T('app.retry') : T('app.downloadForOffline')
    sDelete.style.display = e ? '' : 'none'
    sDelete.textContent = confirmingDelete ? T('app.delete') : T('app.deleteDownload')
    sConfirm.hidden = !confirmingDelete
  }

  function begin() {
    WPDownloads.start({
      slug: slug,
      url: url,
      name: window.ROOM_NAME || slug,
      roomType: Room.type,
      onDone: function () {
        toast(T('app.savedOffline'), 'success')
      },
    })
  }

  btn.addEventListener('click', function (ev) {
    ev.stopPropagation()
    var s = statusOf(get(slug))
    if (!s) {
      // First tap starts the download right away (like the app).
      begin()
      return
    }
    confirmingDelete = false
    render()
    if (!sheet.open) sheet.showModal()
  })

  sMain.addEventListener('click', function () {
    var s = statusOf(get(slug))
    if (s === 'downloading') pause(slug)
    else begin()
  })
  sDelete.addEventListener('click', function () {
    // Two-step delete inside the sheet instead of a confirm() dialog.
    if (!confirmingDelete) {
      confirmingDelete = true
      render()
      return
    }
    confirmingDelete = false
    var wasSaved = Room.usingSavedCopy
    remove(slug)
      .then(function () {
        sheet.close()
        if (wasSaved && Room.useStreamSource) Room.useStreamSource()
      })
      .catch(function () {
        toast(T('app.downloadFailed'), 'error')
      })
  })
  sheet.addEventListener('click', function (e) {
    if (e.target === sheet || e.target.closest('[data-close]')) sheet.close()
  })

  WPDownloads.onChange(function (s) {
    if (s === null || s === slug) render()
  })
  render()

  // A complete saved copy plays from the device instead of streaming.
  savedUrl(slug).then(function (blobUrl) {
    if (blobUrl && Room.useLocalSource) Room.useLocalSource(blobUrl)
  })
})()
