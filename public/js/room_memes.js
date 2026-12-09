/* ==========================================================================
   Soundboard (memes) — shared library, player and "Add sound" dialog
   (window.MemeKit), plus the in-room board when window.Room exists.

   Like the app: pressing a pad plays the clip here at once and sends only
   its id (`meme_play {memeId, seq}`) so it fires on every device in the
   room. Pressing a clip that is still sounding restarts it from zero, so
   rapid taps stutter ("fh fh fh") while different clips overlap. The audio
   is fetched once from /api/memes/:id/download and kept in memory.
   The /memes page (memes.js) uses the same kit but only plays locally.
   ========================================================================== */
;(function () {
  'use strict'

  var MAX_RECORD_MS = 4000 // the app's recording cap
  var MIN_RECORD_MS = 300
  var SERVER_MAX_MS = 6000
  var MAX_BYTES = 1024 * 1024
  var ALLOWED_EXT = ['m4a', 'aac', 'mp4', 'mp3', 'ogg', 'oga', 'opus', 'webm', 'wav', '3gp', 'caf']
  var REC_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']

  /* ---- Library -------------------------------------------------------------- */

  var memes = []
  var revision = ''
  var listeners = []
  var loaded = false
  var refreshing = null

  function notify() {
    listeners.forEach(function (fn) {
      try {
        fn(memes)
      } catch (e) {}
    })
  }

  /** Loads the library; `force` re-asks even when we hold a revision. */
  function refresh(force) {
    if (refreshing) return refreshing
    var url = '/api/memes' + (revision && !force ? '?revision=' + encodeURIComponent(revision) : '')
    refreshing = api('GET', url)
      .then(function (data) {
        if (data && data.changed !== false && Array.isArray(data.memes)) {
          memes = data.memes
          revision = data.revision || ''
        }
        loaded = true
        notify()
        return memes
      })
      .catch(function (err) {
        loaded = true
        notify()
        throw err
      })
      .finally(function () {
        refreshing = null
      })
    return refreshing
  }

  function byId(id) {
    id = Number(id)
    for (var i = 0; i < memes.length; i++) if (memes[i].id === id) return memes[i]
    return null
  }

  /* ---- Player (retrigger) ---------------------------------------------------- */

  var actx = null
  var buffers = {} // id -> Promise<AudioBuffer|{blobUrl}>
  var playing = {} // id -> AudioBufferSourceNode | HTMLAudioElement

  function audioCtx() {
    if (!actx) {
      var C = window.AudioContext || window.webkitAudioContext
      if (C) actx = new C()
    }
    if (actx && actx.state === 'suspended') actx.resume().catch(function () {})
    return actx
  }

  function load(id) {
    if (buffers[id]) return buffers[id]
    var meme = byId(id)
    var url = (meme && meme.downloadPath) || '/api/memes/' + id + '/download'
    buffers[id] = fetch(url, { credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw new Error('download')
        return r.arrayBuffer()
      })
      .then(function (buf) {
        var ctx = audioCtx()
        var copy = buf.slice(0)
        if (!ctx) throw new Error('noctx')
        return new Promise(function (resolve, reject) {
          ctx.decodeAudioData(buf, resolve, reject)
        }).catch(function () {
          // Codec WebAudio can't decode: fall back to an <audio> element.
          return { blobUrl: URL.createObjectURL(new Blob([copy])) }
        })
      })
      .catch(function (e) {
        delete buffers[id]
        throw e
      })
    return buffers[id]
  }

  /** Plays clip `id` here, restarting it if it is still sounding. */
  function play(id) {
    id = Number(id)
    var ctx = audioCtx()
    return load(id)
      .then(function (b) {
        var prev = playing[id]
        if (prev) {
          try {
            if (prev.stop) prev.stop()
            else prev.pause()
          } catch (e) {}
        }
        if (b && b.blobUrl) {
          var a = prev && prev.tagName ? prev : new Audio(b.blobUrl)
          a.currentTime = 0
          a.play().catch(function () {})
          playing[id] = a
          return
        }
        var src = ctx.createBufferSource()
        src.buffer = b
        src.connect(ctx.destination)
        src.onended = function () {
          if (playing[id] === src) delete playing[id]
        }
        src.start(0)
        playing[id] = src
      })
      .catch(function () {})
  }

  function stopAll() {
    Object.keys(playing).forEach(function (id) {
      try {
        var p = playing[id]
        if (p.stop) p.stop()
        else p.pause()
      } catch (e) {}
    })
    playing = {}
  }

  /** Re-fetches the list on the global pushes (a new upload, an admin edit). */
  function attachSocket(socket) {
    if (!socket) return
    socket.on('meme_added', function () {
      refresh(true).catch(function () {})
    })
    socket.on('meme_library_updated', function () {
      refresh(true).catch(function () {})
    })
  }

  function durationLabel(ms) {
    return ((Number(ms) || 0) / 1000).toFixed(1) + 's'
  }

  /* ---- "Add sound" dialog ---------------------------------------------------- */

  var dlg = null
  var clip = null // {blob, durationMs, ext}
  var recState = null

  function buildDialog() {
    dlg = document.createElement('dialog')
    dlg.className = 'sheet meme-add'
    dlg.innerHTML =
      '<div class="sheet-head"><h2>' + esc(T('app.addMeme')) + '</h2>' +
      '<button class="btn btn--small" type="button" data-act="close" aria-label="' + esc(T('app.close')) + '" title="' + esc(T('app.close')) + '">' + icon('x') + '</button></div>' +
      '<div class="sheet-body">' +
      '<div class="meme-rec">' +
      '<button class="meme-rec-btn" type="button" data-act="rec" aria-label="' + esc(T('app.memeRecordHint')) + '">' +
      '<svg class="meme-rec-ring" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46"></circle><circle class="meme-rec-progress" cx="50" cy="50" r="46"></circle></svg>' +
      '<span class="meme-rec-icon">' + icon('mic') + '</span></button>' +
      '<div class="meme-rec-label muted" data-el="label"></div>' +
      '</div>' +
      '<p class="meme-error" data-el="error" hidden></p>' +
      '<div class="meme-pick" data-el="pick"><button class="btn" type="button" data-act="pick">' + icon('folder') + ' ' + esc(T('app.memePickFile')) + '</button>' +
      '<input type="file" accept="audio/*,.m4a,.aac,.mp3,.ogg,.oga,.opus,.webm,.wav,.3gp,.caf" data-el="file" hidden /></div>' +
      '<div class="meme-name" data-el="nameWrap" hidden>' +
      '<label class="meme-name-label">' + esc(T('app.memeName')) + '</label>' +
      '<input class="input" maxlength="40" data-el="name" placeholder="' + esc(T('app.memeNameHint')) + '" />' +
      '</div>' +
      '</div>' +
      '<div class="sheet-foot" data-el="foot" hidden>' +
      '<button class="btn" type="button" data-act="discard">' + esc(T('app.cancel')) + '</button>' +
      '<button class="btn btn--primary" type="button" data-act="upload">' + esc(T('app.addMeme')) + '</button>' +
      '</div>'
    document.body.appendChild(dlg)

    var el = function (n) {
      return dlg.querySelector('[data-el="' + n + '"]')
    }
    var recBtn = dlg.querySelector('[data-act="rec"]')
    var fileInput = el('file')

    dlg.addEventListener('click', function (e) {
      if (e.target === dlg) return closeDialog()
      var act = e.target.closest('[data-act]')
      if (!act) return
      var a = act.getAttribute('data-act')
      if (a === 'close') closeDialog()
      else if (a === 'pick') fileInput.click()
      else if (a === 'discard') resetClip()
      else if (a === 'upload') upload(act)
    })
    dlg.addEventListener('close', function () {
      cancelRecording()
      resetClip()
    })
    // Hold to record (pointer) — Space/Enter on the focused button toggles.
    recBtn.addEventListener('pointerdown', function (e) {
      e.preventDefault()
      if (clip) return
      try {
        recBtn.setPointerCapture(e.pointerId)
      } catch (err) {}
      startRecording()
    })
    recBtn.addEventListener('pointerup', stopRecording)
    recBtn.addEventListener('pointercancel', stopRecording)
    recBtn.addEventListener('keydown', function (e) {
      if (e.key !== ' ' && e.key !== 'Enter') return
      e.preventDefault()
      if (recState) stopRecording()
      else if (!clip) startRecording()
    })
    fileInput.addEventListener('change', function () {
      var f = fileInput.files && fileInput.files[0]
      fileInput.value = ''
      if (f) useFile(f)
    })
  }

  function el(n) {
    return dlg.querySelector('[data-el="' + n + '"]')
  }

  function setError(msg) {
    var e = el('error')
    e.textContent = msg || ''
    e.hidden = !msg
  }

  function render() {
    var recording = !!recState
    var label = el('label')
    if (clip) label.textContent = durationLabel(clip.durationMs)
    else if (recording) label.textContent = durationLabel(recState.elapsed || 0)
    else label.textContent = T('app.memeRecordHint')
    dlg.classList.toggle('is-recording', recording)
    dlg.classList.toggle('has-clip', !!clip)
    var progress = clip ? 1 : recording ? Math.min(1, (recState.elapsed || 0) / MAX_RECORD_MS) : 0
    var ring = dlg.querySelector('.meme-rec-progress')
    ring.style.strokeDashoffset = String(289 * (1 - progress))
    setIcon(dlg.querySelector('.meme-rec-icon'), clip ? 'check' : 'mic')
    el('pick').hidden = !!clip || recording
    el('nameWrap').hidden = !clip
    el('foot').hidden = !clip
  }

  function resetClip() {
    clip = null
    if (dlg) {
      el('name').value = ''
      setError('')
      render()
    }
  }

  function recordType() {
    if (!window.MediaRecorder) return ''
    for (var i = 0; i < REC_TYPES.length; i++) {
      if (MediaRecorder.isTypeSupported(REC_TYPES[i])) return REC_TYPES[i]
    }
    return ''
  }

  function startRecording() {
    if (recState) return
    var type = recordType()
    if (!type || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError(T('room.memesNoRecorder'))
      return
    }
    setError('')
    var st = (recState = { released: false, elapsed: 0, parts: [], type: type })
    render()
    navigator.mediaDevices
      .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      .then(function (stream) {
        st.stream = stream
        if (st.released || recState !== st) {
          stream.getTracks().forEach(function (t) {
            t.stop()
          })
          if (recState === st) recState = null
          render()
          if (st.released) setError(T('app.memeTooShort'))
          return
        }
        var rec = (st.rec = new MediaRecorder(stream, { mimeType: type }))
        rec.ondataavailable = function (ev) {
          if (ev.data && ev.data.size) st.parts.push(ev.data)
        }
        rec.onstop = function () {
          stream.getTracks().forEach(function (t) {
            t.stop()
          })
          clearInterval(st.timer)
          if (recState === st) recState = null
          if (st.cancelled) return render()
          var ms = Math.min(MAX_RECORD_MS, Date.now() - st.start)
          if (ms < MIN_RECORD_MS) {
            render()
            return setError(T('app.memeTooShort'))
          }
          var mime = type.split(';')[0]
          clip = { blob: new Blob(st.parts, { type: mime }), durationMs: ms, ext: /mp4/.test(mime) ? 'm4a' : 'webm' }
          render()
          el('name').focus()
        }
        st.start = Date.now()
        rec.start()
        st.timer = setInterval(function () {
          st.elapsed = Date.now() - st.start
          if (st.elapsed >= MAX_RECORD_MS) stopRecording()
          else render()
        }, 50)
      })
      .catch(function () {
        if (recState === st) recState = null
        render()
        setError(T('app.memeMicDenied'))
      })
  }

  function stopRecording() {
    var st = recState
    if (!st) return
    st.released = true
    if (st.rec && st.rec.state !== 'inactive') st.rec.stop()
  }

  function cancelRecording() {
    var st = recState
    if (!st) return
    st.cancelled = true
    st.released = true
    if (st.rec && st.rec.state !== 'inactive') st.rec.stop()
    recState = null
  }

  /** Measures a picked file's length (decode first; <audio> as a fallback). */
  function measure(file) {
    return file.arrayBuffer().then(function (buf) {
      var ctx = audioCtx()
      return new Promise(function (resolve, reject) {
        if (!ctx) return reject(new Error('noctx'))
        ctx.decodeAudioData(buf, function (b) {
          resolve(b.duration * 1000)
        }, reject)
      }).catch(function () {
        return new Promise(function (resolve, reject) {
          var a = new Audio()
          var url = URL.createObjectURL(file)
          a.preload = 'metadata'
          a.onloadedmetadata = function () {
            var d = a.duration
            URL.revokeObjectURL(url)
            if (isFinite(d) && d > 0) resolve(d * 1000)
            else reject(new Error('duration'))
          }
          a.onerror = function () {
            URL.revokeObjectURL(url)
            reject(new Error('decode'))
          }
          a.src = url
        })
      })
    })
  }

  function useFile(file) {
    setError('')
    var ext = (String(file.name).split('.').pop() || '').toLowerCase()
    if (ALLOWED_EXT.indexOf(ext) === -1) return setError(T('room.memesBadFile'))
    if (file.size > MAX_BYTES) return setError(T('room.memesTooBig'))
    measure(file)
      .then(function (ms) {
        ms = Math.round(ms)
        if (ms > SERVER_MAX_MS) return setError(T('app.memeTooLong'))
        clip = { blob: file, durationMs: Math.max(1, ms), ext: ext }
        var nameInput = el('name')
        if (!nameInput.value.trim()) nameInput.value = String(file.name).replace(/\.[^.]+$/, '').slice(0, 40)
        render()
      })
      .catch(function () {
        setError(T('room.memesBadFile'))
      })
  }

  /** Uploads a clip. Exposed for tests: MemeKit.uploadClip(blob, ms, ext, name). */
  function uploadClip(blob, durationMs, ext, name) {
    var fd = new FormData()
    fd.append('meme', blob, 'meme.' + (ext || 'm4a'))
    fd.append('durationMs', String(Math.round(durationMs)))
    fd.append('name', (name || '').trim() || 'Meme')
    fd.append('uploaderName', kit.uploaderName())
    return api('POST', '/api/memes', fd).then(function (data) {
      refresh(true).catch(function () {})
      return data && data.meme
    })
  }

  function upload(btn) {
    if (!clip || btn.disabled) return
    btn.disabled = true
    uploadClip(clip.blob, clip.durationMs, clip.ext, el('name').value)
      .then(function () {
        btn.disabled = false
        toast(T('app.memeUploaded'), 'success')
        closeDialog()
      })
      .catch(function () {
        btn.disabled = false
        toast(T('app.memeUploadFailed'), 'error')
      })
  }

  function openAddDialog() {
    if (!dlg) buildDialog()
    resetClip()
    if (!dlg.open) dlg.showModal()
  }

  function closeDialog() {
    if (dlg && dlg.open) dlg.close()
  }

  var kit = (window.MemeKit = {
    refresh: refresh,
    list: function () {
      return memes
    },
    loaded: function () {
      return loaded
    },
    byId: byId,
    play: play,
    stopAll: stopAll,
    onChange: function (fn) {
      listeners.push(fn)
    },
    attachSocket: attachSocket,
    openAddDialog: openAddDialog,
    uploadClip: uploadClip,
    durationLabel: durationLabel,
    uploaderName: function () {
      if (window.Room && window.Room.displayName) return window.Room.displayName()
      try {
        return localStorage.getItem('wp_display_name') || ''
      } catch (e) {
        return ''
      }
    },
  })

  /* ---- In-room board ------------------------------------------------------------ */

  var Room = window.Room
  var btn = document.getElementById('memesBtn')
  if (!Room || !Room.player || !btn) return

  var seq = 0
  var board = document.createElement('div')
  board.className = 'meme-board'
  board.id = 'memeBoard'
  board.hidden = true
  board.innerHTML =
    '<div class="meme-board-head">' +
    '<span class="meme-board-title">' + esc(T('app.soundboard')) + '</span>' +
    '<button class="meme-board-icon" type="button" data-act="add" title="' + esc(T('app.addMeme')) + '" aria-label="' + esc(T('app.addMeme')) + '">' + icon('plus') + '</button>' +
    '<button class="meme-board-icon" type="button" data-act="close" aria-label="' + esc(T('app.close')) + '" title="' + esc(T('app.close')) + '">' + icon('x') + '</button>' +
    '</div>' +
    '<div class="meme-grid" data-el="grid"></div>'
  Room.player.appendChild(board)
  var grid = board.querySelector('[data-el="grid"]')

  // Taps inside the board must not toggle the player's controls.
  ;['click', 'touchstart', 'mousedown'].forEach(function (t) {
    board.addEventListener(t, function (e) {
      e.stopPropagation()
    }, { passive: true })
  })

  function renderBoard() {
    if (!loaded) {
      grid.innerHTML = '<div class="meme-board-spinner"></div>'
      return
    }
    if (!memes.length) {
      grid.innerHTML =
        '<div class="meme-board-empty"><p>' + esc(T('app.noMemes')) + '</p>' +
        '<button class="meme-board-addbtn" type="button" data-act="add">' + icon('mic') + ' ' + esc(T('app.addMeme')) + '</button></div>'
      return
    }
    grid.innerHTML = memes
      .map(function (m) {
        return (
          '<button class="meme-pad" type="button" data-meme="' + m.id + '" title="' + esc(m.name) + '">' +
          '<span class="meme-pad-name">' + esc(m.name) + '</span>' +
          '<span class="meme-pad-by" data-el="by"></span>' +
          '<span class="meme-pad-dur">' + esc(durationLabel(m.durationMs)) + '</span></button>'
        )
      })
      .join('')
  }

  function flash(id, by) {
    var pad = grid.querySelector('[data-meme="' + id + '"]')
    if (!pad) return
    pad.classList.remove('is-firing')
    void pad.offsetWidth
    pad.classList.add('is-firing')
    var byEl = pad.querySelector('[data-el="by"]')
    if (byEl) {
      byEl.textContent = by || ''
      clearTimeout(pad._byTimer)
      pad._byTimer = setTimeout(function () {
        byEl.textContent = ''
      }, 1500)
    }
  }

  function press(id) {
    play(id)
    Room.socket.emit('meme_play', { memeId: Number(id), seq: seq++ })
    flash(id, '')
  }

  // pointerdown, not click: a press must fire instantly so stutter-taps work.
  grid.addEventListener('pointerdown', function (e) {
    var pad = e.target.closest('.meme-pad')
    if (!pad || e.button > 0) return
    e.preventDefault()
    press(pad.getAttribute('data-meme'))
  })
  grid.addEventListener('click', function (e) {
    var pad = e.target.closest('.meme-pad')
    // Keyboard activation (Enter/Space) arrives as a click with detail 0.
    if (pad && e.detail === 0) press(pad.getAttribute('data-meme'))
  })
  board.addEventListener('click', function (e) {
    var act = e.target.closest('[data-act]')
    if (!act) return
    var a = act.getAttribute('data-act')
    if (a === 'close') setOpen(false)
    else if (a === 'add') openAddDialog()
  })

  function setOpen(open) {
    board.hidden = !open
    btn.classList.toggle('is-active', open)
    if (open) {
      audioCtx() // unlock audio inside the user gesture
      refresh(false).catch(function () {})
    }
  }
  btn.addEventListener('click', function (e) {
    e.stopPropagation()
    setOpen(board.hidden)
  })

  Room.socket.on('meme_play', function (data) {
    var id = Number(data && data.memeId)
    if (!id) return
    var by = data && typeof data.name === 'string' ? data.name : ''
    if (byId(id)) {
      play(id)
      flash(id, by)
    } else {
      refresh(true)
        .then(function () {
          if (byId(id)) {
            play(id)
            flash(id, by)
          }
        })
        .catch(function () {})
    }
  })

  // Browsers keep audio locked until a user gesture: unlock on the first one
  // so clips fired by others can sound even if this viewer never opened the board.
  ;['pointerdown', 'keydown'].forEach(function (t) {
    document.addEventListener(t, function unlock() {
      document.removeEventListener(t, unlock, true)
      audioCtx()
    }, true)
  })

  attachSocket(Room.socket)
  kit.onChange(renderBoard)
  renderBoard()
  refresh(false).catch(function () {})
  window.addEventListener('pagehide', stopAll)
})()
