/* ==========================================================================
   TeleCinema — room cameras on the website (loaded after room.js).
   --------------------------------------------------------------------------
   Same protocol as the app (see app/services/room_cameras.ts): each camera is
   H.264 (Annex-B, SPS/PPS on key frames) relayed through the socket, and a
   viewer receives only the cameras it lists in `cam_watch`.

     Receive: WebCodecs VideoDecoder -> canvas (turned by the sender's rotation)
     Send:    camera -> 320x240 canvas -> VideoEncoder (baseline, 15 fps,
              200 kbps, a key frame every 2 s and whenever one is asked for)

   Layout (all inside #player, so it stays in fullscreen):
     wide player  -> movie and cameras side by side, a drag line between
     tall player  -> cameras under the movie
   Each camera: click for the menu (make big, hide for me, back to the
   group), double click to make big, drag it out to float over the movie.
   ========================================================================== */
;(function () {
  'use strict'
  var Room = window.Room
  if (!Room || !Room.socket || !Room.player) return
  var socket = Room.socket
  // Cameras go where the live voice goes: this server or a media helper (see room.js).
  var media = Room.media
  var player = Room.player
  var rotor = document.getElementById('playerRotor')
  var micBtn = document.getElementById('micBtn')
  if (!rotor) return

  var W = 320
  var H = 240
  var FPS = 15
  var BITRATE = 200000
  var KEY_EVERY = FPS * 2
  var MIN_SHARE = 0.1
  var MAX_SHARE = 0.7
  var FULL_SHARE = 0.72

  var canDecode = typeof window.VideoDecoder === 'function' && typeof window.EncodedVideoChunk === 'function'
  var canEncode =
    typeof window.VideoEncoder === 'function' &&
    typeof window.VideoFrame === 'function' &&
    !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)

  var allowed = false
  var maxCams = 4
  var cams = {} // socket id -> remote camera
  var order = [] // socket ids in arrival order
  var hidden = {} // id -> true (hidden on this screen only)
  var floating = {} // id -> { x, y } fractions of the player
  var big = null // id or 'me'
  var sideHidden = false
  var fullCall = false
  var share = { wide: 0.5, tall: 0.45 }
  var mine = null // my camera while on

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key)
      localStorage.setItem(key, value)
    } catch (e) {}
    return null
  }
  ;['wide', 'tall'].forEach(function (k) {
    var v = parseFloat(store('tc_cam_share_' + k))
    if (isFinite(v)) share[k] = Math.min(MAX_SHARE, Math.max(MIN_SHARE, v))
  })

  function myId() {
    return socket.id || '' // the same id on a media helper
  }

  function notice(key, vars) {
    if (typeof window.toast === 'function') window.toast(T(key, vars), 'error')
  }

  var CAM_ICON =
    '<svg class="icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>'
  var CAM_OFF_ICON =
    '<svg class="icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 16v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5.66 0H14a2 2 0 0 1 2 2v3.34l1 1L23 7v10"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'

  /* ---- DOM ----------------------------------------------------------------- */

  var handle = document.createElement('div')
  handle.className = 'cam-handle'
  var side = document.createElement('section')
  side.className = 'cam-side'
  side.innerHTML =
    '<div class="cam-head">' +
    '<span class="cam-title"></span>' +
    '<button type="button" class="cam-icon-btn cam-full-btn"></button>' +
    '<button type="button" class="cam-icon-btn cam-hide-btn"></button>' +
    '</div>' +
    '<div class="cam-grid"></div>' +
    '<button type="button" class="cam-hidden-chip" hidden></button>'
  rotor.insertAdjacentElement('afterend', handle)
  handle.insertAdjacentElement('afterend', side)
  var grid = side.querySelector('.cam-grid')
  var fullBtn = side.querySelector('.cam-full-btn')
  var hideBtn = side.querySelector('.cam-hide-btn')
  var hiddenChip = side.querySelector('.cam-hidden-chip')
  side.querySelector('.cam-title').textContent = T('room.cameraTitle')
  hideBtn.innerHTML = icon('x')
  hideBtn.title = T('room.cameraHideSide')

  var floats = document.createElement('div')
  floats.className = 'cam-floats'
  player.appendChild(floats)

  var showChip = document.createElement('button')
  showChip.type = 'button'
  showChip.className = 'cam-show-chip'
  showChip.hidden = true
  player.appendChild(showChip)

  var menu = document.createElement('div')
  menu.className = 'cam-menu'
  menu.hidden = true
  player.appendChild(menu)

  var camBtn = null
  if (micBtn && canEncode) {
    camBtn = document.createElement('button')
    camBtn.type = 'button'
    camBtn.className = 'ctrl-btn cam-btn'
    camBtn.id = 'camBtn'
    camBtn.hidden = true
    micBtn.insertAdjacentElement('afterend', camBtn)
    camBtn.addEventListener('click', function (e) {
      e.stopPropagation()
      if (mine) stopMine()
      else startMine()
    })
  }

  /* ---- H.264 helpers -------------------------------------------------------- */

  /** Start offsets of the NAL units (after their start code) in [b]. */
  function nalStarts(b) {
    var out = []
    for (var i = 0; i + 3 < b.length; i++) {
      if (b[i] === 0 && b[i + 1] === 0) {
        if (b[i + 2] === 1) {
          out.push(i + 3)
          i += 2
        } else if (b[i + 2] === 0 && b[i + 3] === 1) {
          out.push(i + 4)
          i += 3
        }
      }
    }
    return out
  }

  function hasNal(b, type) {
    var s = nalStarts(b)
    for (var i = 0; i < s.length; i++) if ((b[s[i]] & 0x1f) === type) return true
    return false
  }

  function hex2(n) {
    return ('0' + n.toString(16)).slice(-2).toUpperCase()
  }

  /** "avc1.PPCCLL" from the SPS in a key frame, or null. */
  function codecFromKey(b) {
    var s = nalStarts(b)
    for (var i = 0; i < s.length; i++) {
      var at = s[i]
      if ((b[at] & 0x1f) === 7 && at + 3 < b.length) return 'avc1.' + hex2(b[at + 1]) + hex2(b[at + 2]) + hex2(b[at + 3])
    }
    return null
  }

  /** SPS + PPS as Annex-B, from an avcC record (when an encoder gives one). */
  function annexBFromAvcC(desc) {
    try {
      var d = new Uint8Array(desc instanceof ArrayBuffer ? desc : desc.buffer, desc.byteOffset || 0, desc.byteLength)
      var parts = []
      var p = 5
      var nSps = d[p++] & 0x1f
      for (var i = 0; i < nSps; i++) {
        var len = (d[p] << 8) | d[p + 1]
        p += 2
        parts.push(d.subarray(p, p + len))
        p += len
      }
      var nPps = d[p++]
      for (var j = 0; j < nPps; j++) {
        var l2 = (d[p] << 8) | d[p + 1]
        p += 2
        parts.push(d.subarray(p, p + l2))
        p += l2
      }
      var total = parts.reduce(function (n, x) {
        return n + 4 + x.length
      }, 0)
      var out = new Uint8Array(total)
      var o = 0
      parts.forEach(function (x) {
        out.set([0, 0, 0, 1], o)
        out.set(x, o + 4)
        o += 4 + x.length
      })
      return out
    } catch (e) {
      return null
    }
  }

  /* ---- Other cameras -------------------------------------------------------- */

  function makeTile(id) {
    var tile = document.createElement('div')
    tile.className = 'cam-tile'
    tile.dataset.id = id
    var name = document.createElement('span')
    name.className = 'cam-name'
    tile.appendChild(name)
    wireTile(tile, id)
    return tile
  }

  function addCam(c) {
    var id = c.id
    var cam = cams[id]
    if (!cam) {
      cam = cams[id] = { id: id, ts: 0, waitKey: true, lastAsk: 0 }
      order.push(id)
      cam.tile = makeTile(id)
      cam.canvas = document.createElement('canvas')
      cam.canvas.width = W
      cam.canvas.height = H
      cam.tile.insertBefore(cam.canvas, cam.tile.firstChild)
      if (!canDecode) {
        var msg = document.createElement('span')
        msg.className = 'cam-msg'
        msg.textContent = T('room.cameraUnsupported')
        cam.tile.appendChild(msg)
      }
    } else if (cam.width !== c.width || cam.height !== c.height) {
      resetDecoder(cam)
    }
    cam.name = c.name || ''
    cam.width = c.width || W
    cam.height = c.height || H
    cam.rotation = [0, 90, 180, 270].indexOf(Number(c.rotation)) >= 0 ? Number(c.rotation) : 0
    cam.tile.querySelector('.cam-name').textContent = cam.name
  }

  function removeCam(id) {
    var cam = cams[id]
    if (!cam) return
    resetDecoder(cam)
    if (cam.tile.parentNode) cam.tile.parentNode.removeChild(cam.tile)
    delete cams[id]
    order = order.filter(function (x) {
      return x !== id
    })
    delete hidden[id]
    delete floating[id]
    if (big === id) big = null
  }

  function resetDecoder(cam) {
    if (cam.decoder) {
      try {
        if (cam.decoder.state !== 'closed') cam.decoder.close()
      } catch (e) {}
    }
    cam.decoder = null
    cam.waitKey = true
  }

  function askKey(cam) {
    var now = Date.now()
    if (now - cam.lastAsk < 1000) return
    cam.lastAsk = now
    media.emit('cam_key', { id: cam.id })
  }

  function draw(cam, frame) {
    try {
      var c = cam.canvas
      var fw = frame.displayWidth
      var fh = frame.displayHeight
      var turned = cam.rotation === 90 || cam.rotation === 270
      var cw = turned ? fh : fw
      var ch = turned ? fw : fh
      if (c.width !== cw || c.height !== ch) {
        c.width = cw
        c.height = ch
      }
      var ctx = c.getContext('2d')
      ctx.save()
      ctx.translate(cw / 2, ch / 2)
      ctx.rotate((cam.rotation * Math.PI) / 180)
      ctx.drawImage(frame, -fw / 2, -fh / 2, fw, fh)
      ctx.restore()
      cam.tile.classList.add('has-picture')
    } catch (e) {}
    frame.close()
  }

  function decode(cam, data, key) {
    if (!canDecode || hidden[cam.id]) return
    var bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength)
    if (!bytes.length) return
    if (!cam.decoder) {
      if (!key) return askKey(cam)
      var codec = codecFromKey(bytes) || 'avc1.42E01F'
      try {
        cam.decoder = new VideoDecoder({
          output: function (f) {
            draw(cam, f)
          },
          error: function () {
            resetDecoder(cam)
            askKey(cam)
          },
        })
        cam.decoder.configure({ codec: codec, optimizeForLatency: true })
      } catch (e) {
        resetDecoder(cam)
        return
      }
    }
    if (cam.waitKey && !key) return askKey(cam)
    if (cam.decoder.decodeQueueSize > 8) {
      resetDecoder(cam)
      return askKey(cam)
    }
    cam.ts += Math.round(1e6 / FPS)
    try {
      cam.decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: cam.ts, data: bytes }))
      cam.waitKey = false
    } catch (e) {
      resetDecoder(cam)
      askKey(cam)
    }
  }

  /** Tells the server which cameras to send me (hidden ones cost nothing). */
  function watch() {
    if (!canDecode) return media.emit('cam_watch', { ids: [] })
    var ids = order.filter(function (id) {
      return !hidden[id] && (!sideHidden || floating[id])
    })
    media.emit('cam_watch', { ids: ids })
  }

  /* ---- My camera ------------------------------------------------------------- */

  var ENCODER_CODECS = ['avc1.42E01F', 'avc1.42001F', 'avc1.4D401F', 'avc1.42E01E']

  function encoderConfig(codec) {
    return {
      codec: codec,
      width: W,
      height: H,
      bitrate: BITRATE,
      framerate: FPS,
      latencyMode: 'realtime',
      avc: { format: 'annexb' },
    }
  }

  function pickEncoder(i) {
    if (i >= ENCODER_CODECS.length) return Promise.resolve(null)
    var cfg = encoderConfig(ENCODER_CODECS[i])
    return VideoEncoder.isConfigSupported(cfg).then(
      function (r) {
        return r && r.supported ? cfg : pickEncoder(i + 1)
      },
      function () {
        return pickEncoder(i + 1)
      }
    )
  }

  function sendStart() {
    media.emit('cam_start', { width: W, height: H, rotation: 0 })
  }

  function startMine() {
    if (mine || !canEncode) return
    if (!allowed) return notice('room.cameraOffMessage')
    var me = (mine = { starting: true, frames: 0, forceKey: true, config: null })
    media.setActive('cam', true)
    render()
    pickEncoder(0)
      .then(function (cfg) {
        if (!cfg) throw new Error('no-encoder')
        me.cfg = cfg
        return navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: FPS } },
          audio: false,
        })
      })
      .then(function (stream) {
        if (mine !== me) {
          stream.getTracks().forEach(function (t) {
            t.stop()
          })
          return
        }
        me.stream = stream
        me.video = document.createElement('video')
        me.video.muted = true
        me.video.playsInline = true
        me.video.autoplay = true
        me.video.srcObject = stream
        me.video.play().catch(function () {})
        me.canvas = document.createElement('canvas')
        me.canvas.width = W
        me.canvas.height = H
        me.ctx = me.canvas.getContext('2d')
        me.encoder = new VideoEncoder({
          output: function (chunk, meta) {
            if (meta && meta.decoderConfig && meta.decoderConfig.description) {
              var cfg = annexBFromAvcC(meta.decoderConfig.description)
              if (cfg) me.config = cfg
            }
            var buf = new Uint8Array(chunk.byteLength)
            chunk.copyTo(buf)
            var key = chunk.type === 'key'
            // Phones need SPS/PPS on every key frame to start decoding.
            if (key && me.config && !hasNal(buf, 7)) {
              var joined = new Uint8Array(me.config.length + buf.length)
              joined.set(me.config, 0)
              joined.set(buf, me.config.length)
              buf = joined
            }
            media.emit('cam_frame', { key: key, data: buf.buffer })
          },
          error: function () {
            notice('room.cameraFailedMessage')
            stopMine()
          },
        })
        me.encoder.configure(me.cfg)
        me.starting = false
        me.timer = setInterval(function () {
          tick(me)
        }, Math.round(1000 / FPS))
        sendStart()
        render()
      })
      .catch(function (err) {
        if (mine !== me) return
        mine = null
        media.setActive('cam', false)
        if (me.stream)
          me.stream.getTracks().forEach(function (t) {
            t.stop()
          })
        var denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')
        notice(denied ? 'room.cameraPermissionMessage' : 'room.cameraFailedMessage')
        render()
      })
  }

  function tick(me) {
    var v = me.video
    if (!v || v.readyState < 2 || !me.encoder || me.encoder.state !== 'configured') return
    if (me.encoder.encodeQueueSize > 2) return
    // Fill 320x240 from the middle of the camera picture (4:3, no stretching).
    var vw = v.videoWidth
    var vh = v.videoHeight
    if (!vw || !vh) return
    var target = W / H
    var sw = vw
    var sh = vh
    if (vw / vh > target) sw = vh * target
    else sh = vw / target
    me.ctx.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, W, H)
    var frame
    try {
      frame = new VideoFrame(me.canvas, { timestamp: Math.round(performance.now() * 1000) })
      var key = me.forceKey || me.frames % KEY_EVERY === 0
      me.encoder.encode(frame, { keyFrame: key })
      me.forceKey = false
      me.frames++
    } catch (e) {}
    if (frame) frame.close()
  }

  function stopMine() {
    var me = mine
    if (!me) return
    mine = null
    if (me.timer) clearInterval(me.timer)
    if (me.encoder) {
      try {
        if (me.encoder.state !== 'closed') me.encoder.close()
      } catch (e) {}
    }
    if (me.stream)
      me.stream.getTracks().forEach(function (t) {
        t.stop()
      })
    if (big === 'me') big = null
    delete floating.me
    if (!me.starting) media.emit('cam_end')
    media.setActive('cam', false)
    render()
  }

  var myTile = null
  function myTileEl() {
    if (!mine || !mine.video) return null
    if (!myTile) {
      myTile = makeTile('me')
      myTile.classList.add('is-mine', 'has-picture')
    }
    if (myTile.querySelector('video') !== mine.video) {
      var old = myTile.querySelector('video')
      if (old) myTile.removeChild(old)
      myTile.insertBefore(mine.video, myTile.firstChild)
    }
    myTile.querySelector('.cam-name').textContent = T('room.cameraYou')
    return myTile
  }

  /* ---- Tile menu, double click and dragging -------------------------------- */

  function closeMenu() {
    menu.hidden = true
  }

  function openMenu(id, x, y) {
    menu.innerHTML = ''
    function item(label, fn) {
      var b = document.createElement('button')
      b.type = 'button'
      b.textContent = label
      b.addEventListener('click', function (e) {
        e.stopPropagation()
        closeMenu()
        fn()
      })
      menu.appendChild(b)
    }
    item(T(big === id ? 'room.cameraNormalSize' : 'room.cameraMakeBig'), function () {
      big = big === id ? null : id
      render()
    })
    if (floating[id])
      item(T('room.cameraReturn'), function () {
        delete floating[id]
        render()
      })
    if (id === 'me') {
      item(T('room.cameraTurnOff'), stopMine)
    } else {
      item(T('room.cameraHide'), function () {
        hidden[id] = true
        if (big === id) big = null
        delete floating[id]
        if (cams[id]) resetDecoder(cams[id])
        render()
        watch()
      })
    }
    var r = player.getBoundingClientRect()
    menu.hidden = false
    var mx = Math.min(x - r.left, r.width - menu.offsetWidth - 8)
    var my = Math.min(y - r.top, r.height - menu.offsetHeight - 8)
    menu.style.left = Math.max(8, mx) + 'px'
    menu.style.top = Math.max(8, my) + 'px'
  }

  function wireTile(tile, id) {
    // Moves are followed on the window: the tile changes parent (group <->
    // floating layer) while it is dragged, which would drop a pointer capture.
    var drag = null
    function move(e) {
      if (!drag || e.pointerId !== drag.pid) return
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 8) return
      if (!drag.moved) {
        drag.moved = true
        closeMenu()
        tile.classList.add('is-dragging')
      }
      e.preventDefault()
      var r = player.getBoundingClientRect()
      floating[id] = {
        x: (e.clientX - r.left - 80) / r.width,
        y: (e.clientY - r.top - 60) / r.height,
      }
      render()
    }
    function end(e) {
      if (!drag || e.pointerId !== drag.pid) return
      var moved = drag.moved
      drag = null
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      tile.classList.remove('is-dragging')
      if (!moved) return
      tile.dataset.dragged = '1'
      setTimeout(function () {
        delete tile.dataset.dragged
      }, 400)
      // Dropped back on the cameras side: return it to the group.
      var s = side.getBoundingClientRect()
      if (
        player.classList.contains('has-cams') &&
        e.clientX >= s.left &&
        e.clientX <= s.right &&
        e.clientY >= s.top &&
        e.clientY <= s.bottom
      ) {
        delete floating[id]
      }
      render()
      watch()
    }
    tile.addEventListener('pointerdown', function (e) {
      if (e.button > 0) return
      drag = { sx: e.clientX, sy: e.clientY, moved: false, pid: e.pointerId }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
    })
    tile.addEventListener('click', function (e) {
      e.stopPropagation()
      if (tile.dataset.dragged) {
        delete tile.dataset.dragged
        return
      }
      if (!menu.hidden) return closeMenu()
      openMenu(id, e.clientX, e.clientY)
    })
    tile.addEventListener('dblclick', function (e) {
      e.stopPropagation()
      closeMenu()
      big = big === id ? null : id
      render()
    })
    tile.style.touchAction = 'none'
  }

  document.addEventListener('click', function (e) {
    if (!menu.hidden && !menu.contains(e.target)) closeMenu()
  })

  /* ---- Side: drag line, hide, full call --------------------------------------- */

  function isTall() {
    return player.clientHeight > player.clientWidth
  }

  var resizing = null
  handle.addEventListener('pointerdown', function (e) {
    if (fullCall) return
    resizing = { pid: e.pointerId }
    try {
      handle.setPointerCapture(e.pointerId)
    } catch (err) {}
    e.preventDefault()
  })
  handle.addEventListener('pointermove', function (e) {
    if (!resizing || e.pointerId !== resizing.pid) return
    var r = player.getBoundingClientRect()
    var tall = isTall()
    var v = tall ? (r.bottom - e.clientY) / r.height : (r.right - e.clientX) / r.width
    share[tall ? 'tall' : 'wide'] = Math.min(MAX_SHARE, Math.max(MIN_SHARE, v))
    applySize()
  })
  function endResize(e) {
    if (!resizing || (e && e.pointerId !== resizing.pid)) return
    resizing = null
    store('tc_cam_share_wide', String(share.wide))
    store('tc_cam_share_tall', String(share.tall))
  }
  handle.addEventListener('pointerup', endResize)
  handle.addEventListener('pointercancel', endResize)
  handle.style.touchAction = 'none'

  hideBtn.addEventListener('click', function (e) {
    e.stopPropagation()
    sideHidden = true
    fullCall = false
    render()
    watch()
  })
  showChip.addEventListener('click', function (e) {
    e.stopPropagation()
    sideHidden = false
    render()
    watch()
  })
  fullBtn.addEventListener('click', function (e) {
    e.stopPropagation()
    fullCall = !fullCall
    render()
  })
  hiddenChip.addEventListener('click', function (e) {
    e.stopPropagation()
    hidden = {}
    render()
    watch()
  })

  function applySize() {
    var tall = isTall()
    player.classList.toggle('cams-tall', tall)
    var v = fullCall ? FULL_SHARE : share[tall ? 'tall' : 'wide']
    side.style.flexBasis = (v * 100).toFixed(2) + '%'
    // A narrow movie gets the phone layout of the controls (two lines).
    player.classList.toggle('movie-narrow', player.classList.contains('has-cams') && rotor.clientWidth < 700)
    layoutGrid()
    placeFloats()
    if (Room.placeEmojiButton) Room.placeEmojiButton()
  }

  /* ---- Rendering ------------------------------------------------------------- */

  function groupIds() {
    var ids = []
    if (mine && mine.video && !floating.me) ids.push('me')
    order.forEach(function (id) {
      if (!hidden[id] && !floating[id]) ids.push(id)
    })
    return ids
  }

  function tileOf(id) {
    return id === 'me' ? myTileEl() : cams[id] && cams[id].tile
  }

  /** Places the tiles in the side: the best grid for 4:3, or one big + a row. */
  function layoutGrid() {
    var ids = groupIds()
    var gw = grid.clientWidth - 12
    var gh = grid.clientHeight - 12
    if (gw <= 0 || gh <= 0) return
    var gap = 6
    function fit(w, h) {
      return w / h > 4 / 3 ? { w: (h * 4) / 3, h: h } : { w: w, h: (w * 3) / 4 }
    }
    function put(id, x, y, w, h) {
      var t = tileOf(id)
      if (!t) return
      t.style.left = 6 + x + 'px'
      t.style.top = 6 + y + 'px'
      t.style.width = w + 'px'
      t.style.height = h + 'px'
    }
    var bigId = big && ids.indexOf(big) >= 0 && ids.length > 1 ? big : null
    if (bigId) {
      var rest = ids.filter(function (id) {
        return id !== bigId
      })
      var rowH = Math.max(40, gh * 0.24)
      var b = fit(gw, gh - rowH - gap)
      put(bigId, (gw - b.w) / 2, 0, b.w, b.h)
      var each = fit((gw - gap * (rest.length - 1)) / rest.length, rowH)
      var startX = (gw - (each.w * rest.length + gap * (rest.length - 1))) / 2
      rest.forEach(function (id, i) {
        put(id, startX + i * (each.w + gap), b.h + gap, each.w, each.h)
      })
      return
    }
    var n = ids.length
    if (!n) return
    var best = null
    for (var cols = 1; cols <= n; cols++) {
      var rows = Math.ceil(n / cols)
      var s = fit((gw - gap * (cols - 1)) / cols, (gh - gap * (rows - 1)) / rows)
      if (!best || s.w > best.w) best = { cols: cols, rows: rows, w: s.w, h: s.h }
    }
    var totalH = best.rows * best.h + gap * (best.rows - 1)
    var y0 = (gh - totalH) / 2
    ids.forEach(function (id, i) {
      var row = Math.floor(i / best.cols)
      var inRow = Math.min(best.cols, n - row * best.cols)
      var rowW = inRow * best.w + gap * (inRow - 1)
      var col = i % best.cols
      put(id, (gw - rowW) / 2 + col * (best.w + gap), y0 + row * (best.h + gap), best.w, best.h)
    })
  }

  function placeFloats() {
    var pw = player.clientWidth
    var ph = player.clientHeight
    Object.keys(floating).forEach(function (id) {
      var t = tileOf(id)
      if (!t) return
      var w = Math.min(160, pw * 0.3)
      var h = (w * 3) / 4
      var x = Math.min(Math.max(floating[id].x * pw, 4), Math.max(4, pw - w - 4))
      var y = Math.min(Math.max(floating[id].y * ph, 4), Math.max(4, ph - h - 4))
      t.style.left = x + 'px'
      t.style.top = y + 'px'
      t.style.width = w + 'px'
      t.style.height = h + 'px'
    })
  }

  function render() {
    // Drop floats / big for cameras that are gone.
    Object.keys(floating).forEach(function (id) {
      if (id === 'me' ? !(mine && mine.video) : !cams[id] || hidden[id]) delete floating[id]
    })
    var anyCam = order.length > 0 || !!(mine && mine.video)
    var inGroup = groupIds()
    var hiddenCount = Object.keys(hidden).filter(function (id) {
      return cams[id]
    }).length
    var showSide = anyCam && !sideHidden && (inGroup.length > 0 || hiddenCount > 0)
    if (!anyCam) {
      sideHidden = false
      fullCall = false
      big = null
    }
    player.classList.toggle('has-cams', showSide)
    player.classList.toggle('is-full-call', showSide && fullCall)

    // Tiles into the group or the floating layer.
    inGroup.forEach(function (id) {
      var t = tileOf(id)
      if (t && t.parentNode !== grid) grid.appendChild(t)
    })
    Object.keys(floating).forEach(function (id) {
      var t = tileOf(id)
      if (t && t.parentNode !== floats) floats.appendChild(t)
    })
    // Remove tiles that are hidden / gone.
    Array.prototype.slice.call(grid.children).concat(Array.prototype.slice.call(floats.children)).forEach(function (t) {
      var id = t.dataset.id
      var keep = inGroup.indexOf(id) >= 0 || !!floating[id]
      if (!keep) t.parentNode.removeChild(t)
    })
    Array.prototype.forEach.call(grid.children, function (t) {
      t.classList.toggle('is-big', t.dataset.id === big)
    })

    hiddenChip.hidden = hiddenCount === 0
    hiddenChip.textContent = T('room.cameraHidden', { count: hiddenCount })
    var total = order.length + (mine && mine.video ? 1 : 0)
    showChip.hidden = !(anyCam && sideHidden)
    showChip.innerHTML = CAM_ICON + '<span>' + esc(T('room.cameraShowSide', { count: total })) + '</span>'
    fullBtn.innerHTML = icon(fullCall ? 'x' : 'maximize')
    fullBtn.title = T(fullCall ? 'room.cameraBackToMovie' : 'room.cameraFullCall')
    fullBtn.classList.toggle('is-on', fullCall)

    if (camBtn) {
      camBtn.hidden = !allowed
      var on = !!mine
      camBtn.classList.toggle('is-on', on)
      camBtn.classList.toggle('is-busy', !!(mine && mine.starting))
      camBtn.setAttribute('aria-pressed', on ? 'true' : 'false')
      camBtn.innerHTML = on ? CAM_ICON : CAM_OFF_ICON
      camBtn.title = T(on ? 'room.cameraTurnOff' : 'room.cameraTurnOn')
      camBtn.setAttribute('aria-label', camBtn.title)
    }
    applySize()
  }

  if (window.ResizeObserver) {
    new ResizeObserver(function () {
      applySize()
    }).observe(player)
  } else {
    window.addEventListener('resize', applySize)
  }

  /* ---- Socket ----------------------------------------------------------------- */

  media.on('cam_list', function (p) {
    allowed = !!(p && p.enabled)
    maxCams = (p && p.max) || maxCams
    var items = ((p && p.items) || []).filter(function (c) {
      return c && c.id && c.id !== myId()
    })
    var ids = {}
    items.forEach(function (c) {
      ids[c.id] = true
    })
    order.slice().forEach(function (id) {
      if (!ids[id]) removeCam(id)
    })
    items.forEach(addCam)
    Object.keys(hidden).forEach(function (id) {
      if (!ids[id]) delete hidden[id]
    })
    if (!allowed && mine) stopMine()
    else if (mine && !mine.starting) sendStart() // after a reconnect the server forgot it
    render()
    watch()
  })

  media.on('cam_start', function (c) {
    if (!c || !c.id || c.id === myId()) return
    addCam(c)
    render()
    watch()
  })

  media.on('cam_end', function (p) {
    if (!p || !p.id || p.id === myId()) return
    removeCam(p.id)
    render()
    watch()
  })

  media.on('cam_frame', function (p) {
    var cam = p && cams[p.id]
    if (cam && p.data) decode(cam, p.data, p.key === true)
  })

  media.on('cam_key', function () {
    if (mine) mine.forceKey = true
  })

  media.on('cam_full', function (p) {
    stopMine()
    notice('room.cameraFullMessage', { max: (p && p.max) || maxCams })
  })

  media.on('cam_off', function () {
    stopMine()
    notice('room.cameraOffMessage')
  })

  // The cameras moved to or from a media helper: the new path sends its own list.
  media.onSwitch(function () {
    order.slice().forEach(removeCam)
    if (mine) mine.forceKey = true
    render()
  })

  window.addEventListener('pagehide', function () {
    if (mine) stopMine()
  })

  render()
})()
