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

   A viewer who already has the video file can attach it instead of
   downloading (download rooms): the picked file is copied into the same
   store (entry flag `local`), so it plays on every later visit and shows in
   the list like any download. Nothing is uploaded.

   A finished copy can be saved out of the browser's storage to a normal file
   on the device (saveToDevice, used by the /downloads list).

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
      // An attach cut short by a closed tab can't be resumed (its bytes came
      // from the viewer's file, not the server): forget it.
      if (e.local) {
        dropEntry(slug)
        return null
      }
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

  /**
   * Deletes saved files that have no index entry (e.g. an attach cut short by
   * a closed tab), so they never take space the list can't show or free.
   * Every job writes its entry before it opens its file, and a file another
   * tab is writing can't be removed, so a live download is never touched.
   */
  function sweep() {
    if (!supported) return Promise.resolve()
    var idx = readIndex()
    var keep = {}
    Object.keys(idx).concat(Object.keys(jobs)).forEach(function (slug) {
      keep[fileName(slug)] = true
    })
    return dir()
      .then(function (d) {
        var names = []
        var it = d.values()
        function step() {
          return it.next().then(function (r) {
            if (r.done) return
            if (r.value.kind === 'file' && r.value.name.indexOf(PREFIX) === 0 && !keep[r.value.name]) names.push(r.value.name)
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
      .catch(function () {})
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
    // Bytes on disk without a server-download entry (an unfinished attach, or
    // a file that lost its entry) must not be continued with server bytes.
    var fresh = !prev.slug || !!prev.local
    if (prev.local) prev = {}
    var entry = {
      slug: slug,
      name: opts.name || prev.name || slug,
      roomType: opts.roomType || prev.roomType || '',
      // Series rooms key copies per episode (`<slug>~ep<id>`); `room` is the slug.
      room: opts.room || prev.room || slug,
      episodeId: opts.episodeId || prev.episodeId || null,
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
      return writer
        .end()
        .then(function () {
          // A stream URL has no extension: note the real type for "Save to device".
          if (job.deleted || status !== 'done' || entryExt(entry)) return
          return fileFor(slug)
            .then(sniffExt)
            .then(function (ext) {
              entry.ext = ext
            })
            .catch(function () {})
        })
        .then(function () {
          if (job.deleted) return
          entry.status = status
          putEntry(entry)
          notify(slug)
        })
    }

    writer
      .call({ cmd: 'open', name: fileName(slug), truncate: fresh })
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
          return pump(res.body.getReader(), writer, entry, progress)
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
  }

  /** Appends everything `reader` yields to the entry's file, in FLUSH_BYTES steps. */
  function pump(reader, writer, entry, progress) {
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

  /**
   * Attaches a video file the viewer already has as room `opts.slug`'s saved
   * copy: the file is copied into the store (never uploaded) and ends as a
   * normal "done" entry flagged `local`. A copy that fails or is interrupted
   * is discarded — it can't be resumed from the server.
   */
  function importFile(opts) {
    var slug = opts.slug
    var file = opts.file
    if (!supported || jobs[slug] || !file) return
    var prev = get(slug) || {}
    if (prev.status === 'done') return
    var entry = {
      slug: slug,
      name: opts.name || slug,
      roomType: opts.roomType || '',
      room: opts.room || slug,
      episodeId: opts.episodeId || null,
      url: '',
      local: true,
      fileName: file.name || '',
      total: file.size || 0,
      saved: 0,
      status: 'downloading',
      createdAt: Date.now(),
    }
    if (navigator.storage.persist) navigator.storage.persist().catch(function () {})

    var reader = null
    var writer = new Writer()
    var job = {
      controller: {
        abort: function () {
          if (reader) reader.cancel().catch(function () {})
        },
      },
      writer: writer,
      entry: entry,
      stopped: false,
      local: true,
    }
    jobs[slug] = job
    putEntry(entry)
    notify(slug)

    var lastSave = 0
    function progress(force) {
      var now = Date.now()
      if (!force && now - lastSave < SAVE_EVERY_MS) return
      lastSave = now
      if (jobs[slug] !== job) return
      putEntry(entry)
      notify(slug)
    }

    writer
      .call({ cmd: 'open', name: fileName(slug), truncate: true })
      .then(function () {
        reader = file.stream().getReader()
        return pump(reader, writer, entry, progress)
      })
      .then(function () {
        if (job.stopped || entry.saved !== entry.total || !entry.saved) throw new Error('short')
        if (jobs[slug] !== job) return
        delete jobs[slug]
        return writer.end().then(function () {
          entry.status = 'done'
          putEntry(entry)
          notify(slug)
          if (opts.onDone) opts.onDone()
        })
      })
      .catch(function () {
        // remove() already cleaned up a deleted job.
        if (jobs[slug] !== job) return
        delete jobs[slug]
        return writer
          .end()
          .then(function () {
            return removeFile(slug).catch(function () {})
          })
          .then(function () {
            dropEntry(slug)
            notify(slug)
            if (!job.stopped && opts.onError) opts.onError()
          })
      })
  }

  /** Stops a running download, keeping what is saved. */
  function pause(slug) {
    var job = jobs[slug]
    if (!job) return
    // An attach can't be continued later, so stopping it discards it.
    if (job.local) return remove(slug)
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

  /* ---- Save to device ------------------------------------------------------ */

  var EXT_RE = /\.([A-Za-z0-9]{2,5})$/
  /** mp4 / mkv / webm from the first bytes (stream URLs carry no extension). */
  function sniffExt(file) {
    return file
      .slice(0, 64)
      .arrayBuffer()
      .then(function (buf) {
        var b = new Uint8Array(buf)
        if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
          var head = ''
          for (var i = 0; i < b.length; i++) head += String.fromCharCode(b[i])
          return head.indexOf('webm') >= 0 ? 'webm' : 'mkv'
        }
        return 'mp4'
      })
      .catch(function () {
        return 'mp4'
      })
  }
  /** "<room name>.<ext>" with characters a file name can't hold removed. */
  function exportName(entry, ext) {
    var base = String(entry.name || entry.slug)
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120)
    return (base || entry.slug) + '.' + ext
  }
  function entryExt(entry) {
    if (entry.ext) return entry.ext
    var m = EXT_RE.exec(entry.fileName || '') || EXT_RE.exec(String(entry.url || '').split(/[?#]/)[0])
    return m ? m[1].toLowerCase() : ''
  }

  /**
   * Copies a finished saved video out of the browser's storage into a normal
   * file on the device. Must be called from a click. Resolves true when the
   * file was written (or handed to the browser's downloads), false when the
   * viewer dismissed the save dialog.
   */
  function saveToDevice(slug) {
    var e = get(slug)
    if (!supported || !e || e.status !== 'done') return Promise.reject(new Error('not_saved'))
    var known = entryExt(e)
    if (typeof window.showSaveFilePicker === 'function') {
      // The picker needs the click's activation, so it opens before any
      // other async work (an older entry of unknown type is offered as .mp4).
      return window
        .showSaveFilePicker({ suggestedName: exportName(e, known || 'mp4') })
        .then(
          function (handle) {
            return fileFor(slug)
              .then(function (file) {
                return handle.createWritable().then(function (out) {
                  return file.stream().pipeTo(out)
                })
              })
              .then(function () {
                return true
              })
          },
          function (err) {
            if (err && err.name === 'AbortError') return false
            throw err
          }
        )
    }
    // No save dialog (Firefox / Safari): hand the file to the browser's downloads.
    return fileFor(slug).then(function (file) {
      return (known ? Promise.resolve(known) : sniffExt(file)).then(function (ext) {
        var href = URL.createObjectURL(file)
        var a = document.createElement('a')
        a.href = href
        a.download = exportName(e, ext)
        a.style.display = 'none'
        document.body.appendChild(a)
        a.click()
        a.remove()
        setTimeout(function () {
          URL.revokeObjectURL(href)
        }, 60000)
        return true
      })
    })
  }

  // A tab closing mid-download leaves the entry paused (it can't continue);
  // an unfinished attach is forgotten.
  window.addEventListener('pagehide', function () {
    Object.keys(jobs).forEach(function (slug) {
      if (jobs[slug].local) return dropEntry(slug)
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
    importFile: importFile,
    saveToDevice: saveToDevice,
    pause: pause,
    remove: remove,
    removeAll: removeAll,
    sweep: sweep,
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
  // Series rooms may switch to an episode with a server file later on.
  var isSeriesType = Room.type === 'upload' || Room.type === 'download' || Room.type === 'local'
  if (!supported || (!url && !isSeriesType)) {
    slot.hidden = true
    return
  }
  slot.hidden = !url
  /** Saved copies are per episode in series rooms (Room.mediaKey). */
  function key() {
    return Room.mediaKey ? Room.mediaKey() : Room.slug
  }
  /** The current episode's title (series rooms), set on a switch. */
  var episodeTitle = ''
  /** "Room — Episode" for a series copy, else the room name. */
  function copyName() {
    var room = window.ROOM_NAME || Room.slug
    var ep = (Room.episodeTitle && Room.episodeTitle()) || episodeTitle
    return Room.episodeId && ep ? room + ' — ' + ep : room
  }
  /**
   * Feature 8: the size of the room's (current episode's) server file, used
   * to warn before attaching a different file. null = unknown.
   */
  var serverSize = null
  function loadServerSize() {
    serverSize = null
    if (!window.api) return
    window
      .api('GET', '/api/rooms/' + encodeURIComponent(Room.slug))
      .then(function (d) {
        var size = d && d.room ? Number(d.room.videoSize) : NaN
        serverSize = isFinite(size) && size > 0 ? size : null
      })
      .catch(function () {})
  }

  var RING = 2 * Math.PI * 10
  var btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'ctrl-btn dl-btn'
  btn.innerHTML =
    '<svg class="dl-ring" viewBox="0 0 24 24" aria-hidden="true">' +
    '<circle class="dl-ring-track" cx="12" cy="12" r="10"></circle>' +
    '<circle class="dl-ring-fill" cx="12" cy="12" r="10" stroke-dasharray="' + RING + '" stroke-dashoffset="' + RING + '"></circle>' +
    '</svg><span class="dl-icon" aria-hidden="true">' + icon('download') + '</span>'
  slot.appendChild(btn)
  var ringFill = btn.querySelector('.dl-ring-fill')
  var dlIcon = btn.querySelector('.dl-icon')

  // Details sheet (top layer, so it also shows over a fullscreen player).
  var sheet = document.createElement('dialog')
  sheet.className = 'sheet dl-sheet'
  sheet.innerHTML =
    '<div class="sheet-head"><h2>' + esc(T('app.downloadForOffline')) + '</h2>' +
    '<button class="btn btn--small" type="button" data-close aria-label="' + esc(T('app.close')) + '" title="' + esc(T('app.close')) + '">' + icon('x') + '</button></div>' +
    '<div class="sheet-body">' +
    '<div class="dl-sheet-name"></div>' +
    '<div class="dl-sheet-status"></div>' +
    '<div class="dl-bar"><div class="dl-bar-fill"></div></div>' +
    '<p class="dl-sheet-confirm" hidden>' + esc(T('app.deleteDownloadConfirm')) + '</p>' +
    '<p class="muted dl-sheet-note">' + esc(T('room.dlTabNote')) + '</p>' +
    '<a class="dl-sheet-link" href="/downloads">' + esc(T('room.dlAllDownloads')) + ' ' + icon(document.dir === 'rtl' ? 'chevron-left' : 'chevron-right') + '</a>' +
    '</div>' +
    '<div class="sheet-foot">' +
    '<button class="btn btn--danger" type="button" data-act="delete">' + esc(T('app.deleteDownload')) + '</button>' +
    '<button class="btn btn--primary" type="button" data-act="main"></button>' +
    '</div>'
  document.body.appendChild(sheet)

  // Download rooms: a small choice before the first download — fetch the
  // server's copy, or attach the same file from this device.
  var canAttach = Room.type === 'download' && !!window.LocalMedia
  var choice = document.createElement('dialog')
  choice.className = 'sheet dl-sheet'
  choice.innerHTML =
    '<div class="sheet-head"><h2>' + esc(T('app.downloadForOffline')) + '</h2>' +
    '<button class="btn btn--small" type="button" data-close aria-label="' + esc(T('app.close')) + '" title="' + esc(T('app.close')) + '">' + icon('x') + '</button></div>' +
    '<div class="sheet-body dl-choice">' +
    '<button class="dl-choice-item" type="button" data-choice="download">' +
    '<span class="dl-choice-icon" aria-hidden="true">' + icon('download') + '</span>' +
    '<span class="dl-choice-text"><strong>' + esc(T('app.downloadFromServer')) + '</strong></span></button>' +
    '<button class="dl-choice-item" type="button" data-choice="attach">' +
    '<span class="dl-choice-icon" aria-hidden="true">' + icon('folder') + '</span>' +
    '<span class="dl-choice-text"><strong>' + esc(T('app.attachLocalCopy')) + '</strong>' +
    '<span class="muted">' + esc(T('app.attachHint')) + '</span></span></button>' +
    '</div>'
  document.body.appendChild(choice)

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
        return (e.local ? T('app.preparingLocalFile') : T('app.downloadingVideo')) + ' ' + Math.round(pct(e) * 100) + '% · ' + sizes
      case 'paused':
        return T('app.downloadPaused') + ' · ' + Math.round(pct(e) * 100) + '% · ' + sizes
      default:
        return T('app.downloadFailed')
    }
  }

  function render() {
    var e = get(key())
    var s = statusOf(e)
    btn.classList.remove('is-downloading', 'is-paused', 'is-done', 'is-error')
    if (s) btn.classList.add('is-' + s)
    var p = s === 'done' ? 1 : pct(e)
    ringFill.setAttribute('stroke-dashoffset', String(RING * (1 - p)))
    var copying = s === 'downloading' && e.local
    setIcon(dlIcon, s === 'done' ? 'check' : copying ? 'dots' : s === 'downloading' ? 'pause' : s === 'error' ? 'alert' : 'download')
    var label = statusText(e)
    btn.title = label
    btn.setAttribute('aria-label', label)

    sName.textContent = copyName()
    sStatus.textContent = label
    sBarFill.style.width = Math.round(p * 100) + '%'
    sMain.style.display = s === 'done' || copying ? 'none' : ''
    sMain.textContent =
      s === 'downloading' ? T('app.pause') : s === 'paused' ? T('app.resume') : s === 'error' ? T('app.retry') : T('app.downloadForOffline')
    sDelete.style.display = e ? '' : 'none'
    sDelete.textContent = confirmingDelete ? T('app.delete') : copying ? T('app.cancel') : T('app.deleteDownload')
    sConfirm.hidden = !confirmingDelete
  }

  function begin() {
    WPDownloads.start({
      slug: key(),
      room: Room.slug,
      episodeId: Room.episodeId || null,
      url: url,
      name: copyName(),
      roomType: Room.type,
      onDone: function () {
        toast(T('app.savedOffline'), 'success')
      },
    })
  }

  /** Plays the finished saved copy in place of the stream. */
  function playSaved() {
    var e = get(key())
    return savedUrl(key()).then(function (blobUrl) {
      if (blobUrl && Room.useLocalSource) Room.useLocalSource(blobUrl, { attached: !!(e && e.local) })
    })
  }

  /** Attach my copy: pick the file (inside the click), then keep it for the room. */
  function attach() {
    window.LocalMedia.pick().then(function (picked) {
      if (!picked || !picked.file) return
      // A file of another size is probably another video: ask first.
      if (serverSize && picked.file.size !== serverSize) {
        sizeAsk.onyes = function () {
          importPicked(picked)
        }
        if (!sizeAsk.open) sizeAsk.showModal()
        return
      }
      importPicked(picked)
    })
  }
  function importPicked(picked) {
    WPDownloads.importFile({
        slug: key(),
        room: Room.slug,
        episodeId: Room.episodeId || null,
        file: picked.file,
        name: copyName(),
        roomType: Room.type,
        onDone: function () {
          toast(T('app.savedOffline'), 'success')
          playSaved()
        },
        onError: function () {
          toast(T('app.localFileError'), 'error')
        },
      })
  }

  // "Different size — use it anyway?" before attaching (never silently).
  var sizeAsk = document.createElement('dialog')
  sizeAsk.className = 'sheet dl-sheet'
  sizeAsk.innerHTML =
    '<div class="sheet-head"><h2>' + esc(T('app.attachLocalCopy')) + '</h2></div>' +
    '<div class="sheet-body"><p>' + esc(T('room.attachSizeDiffers')) + '</p></div>' +
    '<div class="sheet-foot">' +
    '<button class="btn" type="button" data-close>' + esc(T('app.cancel')) + '</button>' +
    '<button class="btn btn--primary" type="button" data-yes>' + esc(T('room.useAnyway')) + '</button>' +
    '</div>'
  document.body.appendChild(sizeAsk)
  sizeAsk.addEventListener('click', function (e) {
    var yes = e.target.closest('[data-yes]')
    if (!yes && e.target !== sizeAsk && !e.target.closest('[data-close]')) return
    sizeAsk.close()
    var fn = sizeAsk.onyes
    sizeAsk.onyes = null
    if (yes && fn) fn()
  })

  choice.addEventListener('click', function (e) {
    if (e.target === choice || e.target.closest('[data-close]')) return choice.close()
    var item = e.target.closest('[data-choice]')
    if (!item) return
    choice.close()
    if (item.getAttribute('data-choice') === 'attach') attach()
    else begin()
  })

  btn.addEventListener('click', function (ev) {
    ev.stopPropagation()
    var s = statusOf(get(key()))
    if (!s) {
      if (canAttach) {
        if (!choice.open) choice.showModal()
        return
      }
      // First tap starts the download right away (like the app).
      begin()
      return
    }
    confirmingDelete = false
    render()
    if (!sheet.open) sheet.showModal()
  })

  sMain.addEventListener('click', function () {
    var s = statusOf(get(key()))
    if (s === 'downloading') pause(key())
    else begin()
  })
  sDelete.addEventListener('click', function () {
    var cur = get(key())
    var copying = !!cur && cur.status === 'downloading' && cur.local
    // Two-step delete inside the sheet instead of a confirm() dialog
    // (canceling an unfinished attach needs no confirmation).
    if (!confirmingDelete && !copying) {
      confirmingDelete = true
      render()
      return
    }
    confirmingDelete = false
    var wasSaved = Room.usingSavedCopy
    remove(key())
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
    if (s === null || s === key()) render()
  })
  render()

  // An attached file this browser can't play: drop it and stream again, so the
  // room isn't stuck on a broken copy at every visit.
  if (Room.video) {
    Room.video.addEventListener('error', function () {
      var e = get(key())
      if (!Room.usingSavedCopy || !e || !e.local) return
      remove(key())
        .catch(function () {})
        .then(function () {
          if (Room.useStreamSource) Room.useStreamSource()
          toast(T('app.localFileError'), 'error')
        })
    })
  }

  // A complete saved copy plays from the device instead of streaming.
  playSaved()
  // Bytes left by an attach that never finished (closed tab) are dropped.
  if (!get(key())) sweep()
  if (canAttach) loadServerSize()

  // Series rooms: another episode is playing. Saved copies are kept per
  // episode, so the button now shows (and plays) only this episode's copy.
  Room.on('episode', function (ep) {
    if (ep && typeof ep.title === 'string') episodeTitle = ep.title
    url = Room.streamUrl ? Room.streamUrl() : ''
    slot.hidden = !url
    confirmingDelete = false
    if (sheet.open) sheet.close()
    render()
    if (canAttach) loadServerSize()
    playSaved()
  })
})()
