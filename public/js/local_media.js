/* ==========================================================================
   Watch Party — local media store ("Play locally" rooms)
   --------------------------------------------------------------------------
   The web twin of the app's on-device cache for `local` rooms: each viewer
   supplies their own copy of the video, which is never uploaded. The chosen
   file is remembered per room in IndexedDB so the next visit plays it again
   without re-picking:

     • Chrome / Edge — a FileSystemFileHandle (no copy; the browser may ask
       to re-allow reading it, which needs a click).
     • Firefox / Safari — the File itself (the browser keeps a local copy,
       like the app's "Preparing local copy…").

   Exposes window.LocalMedia = { pick, save, load, fileFrom, remove }.
   ========================================================================== */

;(function () {
  'use strict'

  var DB_NAME = 'wp_local_media'
  var STORE = 'files'
  var VIDEO_EXTS = ['.mp4', '.m4v', '.webm', '.ogv', '.ogg', '.mov', '.mkv']

  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error('no indexedDB'))
      var req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = function () {
        req.result.createObjectStore(STORE)
      }
      req.onsuccess = function () { resolve(req.result) }
      req.onerror = function () { reject(req.error) }
    })
  }

  function tx(mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(STORE, mode)
        var result
        t.oncomplete = function () { db.close(); resolve(result) }
        t.onerror = t.onabort = function () { db.close(); reject(t.error) }
        var req = fn(t.objectStore(STORE))
        if (req) req.onsuccess = function () { result = req.result }
      })
    })
  }

  /**
   * Opens a video picker. Resolves { file, handle } (handle only where the
   * File System Access API exists), or null when the picker is dismissed.
   */
  function pick() {
    if (typeof window.showOpenFilePicker === 'function') {
      return window
        .showOpenFilePicker({
          multiple: false,
          types: [{ description: 'Video', accept: { 'video/*': VIDEO_EXTS } }],
        })
        .then(function (handles) {
          var handle = handles && handles[0]
          if (!handle) return null
          return handle.getFile().then(function (file) {
            return { file: file, handle: handle }
          })
        })
        .catch(function () { return null })
    }
    return new Promise(function (resolve) {
      var input = document.createElement('input')
      input.type = 'file'
      input.accept = 'video/*,' + VIDEO_EXTS.join(',')
      input.style.display = 'none'
      document.body.appendChild(input)
      input.addEventListener('change', function () {
        var file = input.files && input.files[0]
        input.remove()
        resolve(file ? { file: file, handle: null } : null)
      })
      input.addEventListener('cancel', function () {
        input.remove()
        resolve(null)
      })
      input.click()
    })
  }

  /** Remembers the picked file for a room. Resolves true when stored. */
  function save(slug, picked) {
    if (!picked || !picked.file) return Promise.resolve(false)
    var entry = picked.handle
      ? { handle: picked.handle, name: picked.file.name }
      : { blob: picked.file, name: picked.file.name }
    return tx('readwrite', function (s) { return s.put(entry, slug) })
      .then(function () { return true })
      .catch(function () { return false })
  }

  /** The remembered entry for a room, or null. */
  function load(slug) {
    return tx('readonly', function (s) { return s.get(slug) })
      .then(function (e) { return e || null })
      .catch(function () { return null })
  }

  /**
   * Turns a remembered entry into a playable File. With `interactive` (inside
   * a click) a handle may ask the browser to re-allow reading it. Resolves
   * null when the file can't be read (moved/deleted, or permission refused).
   */
  function fileFrom(entry, interactive) {
    if (!entry) return Promise.resolve(null)
    if (entry.blob) return Promise.resolve(entry.blob)
    var h = entry.handle
    if (!h || typeof h.getFile !== 'function') return Promise.resolve(null)
    var opts = { mode: 'read' }
    var perm = typeof h.queryPermission === 'function'
      ? h.queryPermission(opts)
      : Promise.resolve('granted')
    return perm
      .then(function (state) {
        if (state === 'granted') return 'granted'
        if (interactive && typeof h.requestPermission === 'function') return h.requestPermission(opts)
        return state
      })
      .then(function (state) { return state === 'granted' ? h.getFile() : null })
      .catch(function () { return null })
  }

  /** Forgets a room's remembered file. */
  function remove(slug) {
    return tx('readwrite', function (s) { return s.delete(slug) }).catch(function () {})
  }

  window.LocalMedia = { pick: pick, save: save, load: load, fileFrom: fileFrom, remove: remove }
})()
