/* ==========================================================================
   Jump-scare cam.

   Whoever controls the room presses "Snap" at a scary moment (`scare_snap`).
   Every viewer who turned the scare cam on takes ONE photo of their own face
   and sends it (`scare_photo`); the server only passes it on to the room.
   Nothing is saved anywhere: the photos live in this page's memory and are
   gone on leaving the room. The camera opens only for the snap, and only for
   someone who ticked the box (off by default, remembered on this device).
   ========================================================================== */
;(function () {
  'use strict'
  var Room = window.Room
  var btn = document.getElementById('scareBtn')
  var sheet = document.getElementById('scareSheet')
  if (!Room || !Room.socket || !btn || !sheet) return

  var socket = Room.socket
  var join = document.getElementById('scareJoin')
  var grid = document.getElementById('scarePhotos')
  var empty = document.getElementById('scareEmpty')
  var KEY = 'tc_scare_on'
  var WIDTH = 320
  var MAX = 150000 // the server drops anything over 160 000 characters
  var photos = [] // {name, image}: this page's memory only

  function on() {
    try { return localStorage.getItem(KEY) === '1' } catch (e) { return false }
  }
  function camera() {
    return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 } }, audio: false })
  }
  function stop(stream) {
    stream.getTracks().forEach(function (t) { t.stop() })
  }

  /** One small JPEG of the camera, as a data URL. The camera is closed again. */
  function takePhoto() {
    return camera().then(function (stream) {
      var v = document.createElement('video')
      v.muted = true
      v.playsInline = true
      v.srcObject = stream
      return v.play()
        .then(function () {
          // A moment for the camera to settle its exposure.
          return new Promise(function (r) { setTimeout(r, 350) })
        })
        .then(function () {
          var w = v.videoWidth || WIDTH
          var h = v.videoHeight || (WIDTH * 3) / 4
          var c = document.createElement('canvas')
          c.width = WIDTH
          c.height = Math.round((WIDTH * h) / w)
          c.getContext('2d').drawImage(v, 0, 0, c.width, c.height)
          var q = 0.7
          var url = c.toDataURL('image/jpeg', q)
          while (url.length > MAX && q > 0.2) {
            q -= 0.15
            url = c.toDataURL('image/jpeg', q)
          }
          return url
        })
        .then(
          function (url) { stop(stream); return url },
          function (e) { stop(stream); throw e }
        )
    })
  }

  function render() {
    grid.textContent = ''
    photos.forEach(function (p) {
      var f = document.createElement('figure')
      f.className = 'scare-photo'
      var img = document.createElement('img')
      img.src = p.image
      img.alt = p.name
      var cap = document.createElement('figcaption')
      cap.textContent = p.name
      f.appendChild(img)
      f.appendChild(cap)
      grid.appendChild(f)
    })
    empty.hidden = photos.length > 0
    btn.classList.toggle('has-photos', photos.length > 0)
  }

  function open() {
    join.checked = on()
    render()
    if (!sheet.open) sheet.showModal()
  }

  btn.addEventListener('click', open)
  document.getElementById('scareClose').addEventListener('click', function () { sheet.close() })
  document.getElementById('scareSnap').addEventListener('click', function () {
    socket.emit('scare_snap')
    sheet.close()
  })

  join.addEventListener('change', function () {
    if (!join.checked) {
      try { localStorage.removeItem(KEY) } catch (e) {}
      return
    }
    // Ask for the camera now, so the snap itself is not held up by the question.
    camera().then(
      function (stream) {
        stop(stream)
        try { localStorage.setItem(KEY, '1') } catch (e) {}
      },
      function () {
        join.checked = false
        if (window.showToast) window.showToast(window.T('app.scareNoCamera'), 'error')
      }
    )
  })

  socket.on('scare_snap', function (snap) {
    if (!snap || typeof snap.id !== 'string') return
    if (window.showToast) window.showToast(window.T('app.scareSnapped', { name: snap.by || '' }))
    if (!on()) return
    takePhoto().then(
      function (image) { socket.emit('scare_photo', { id: snap.id, image: image }) },
      function () {}
    )
  })

  socket.on('scare_photo', function (p) {
    if (!p || typeof p.image !== 'string' || p.image.indexOf('data:image/jpeg;base64,') !== 0) return
    photos.push({ name: String(p.name || ''), image: p.image })
    if (photos.length > 60) photos.shift()
    render()
  })

  // The photos are shown when the video ends.
  if (Room.video) {
    Room.video.addEventListener('ended', function () {
      if (photos.length) open()
    })
  }
})()
