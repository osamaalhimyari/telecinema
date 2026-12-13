/*
 * Empty rooms (created before they had a video): the host adds the video —
 * a link the server downloads, a YouTube link, a magnet, a file, or a result
 * from one of the link sources (Admin → Sources). POST /api/rooms/:slug/source.
 * When the video is in, the server sends `room_video_ready` and every viewer
 * reloads the room, which then plays it.
 */
;(function () {
  'use strict'

  var Room = window.Room
  if (!Room || window.ROOM_TYPE !== 'empty') return
  var slug = window.ROOM_SLUG

  var sheet = document.getElementById('addVideoSheet')
  var openBtn = document.getElementById('addVideoBtn')
  if (!sheet || !openBtn) return

  var urlInput = document.getElementById('avUrl')
  var magnetInput = document.getElementById('avMagnet')
  var fileInput = document.getElementById('avFile')
  var addBtn = document.getElementById('avAddBtn')
  var errorEl = document.getElementById('avError')
  var progress = document.getElementById('avProgress')
  var progressFill = document.getElementById('avProgressFill')
  var progressLabel = document.getElementById('avProgressLabel')
  var sourcesBox = document.getElementById('avSources')
  // Created as a stream room: links are streamed, nothing else is offered.
  var streamOnly = window.ROOM_VIDEO_MODE === 'stream'
  var mode = streamOnly ? 'stream' : 'link'
  var busy = false
  var base = '/api/rooms/' + encodeURIComponent(slug) + '/source'

  function setBusy(on, pct, label) {
    busy = on
    addBtn.disabled = on
    progress.hidden = !on
    progressFill.style.width = (pct || 0) + '%'
    progressLabel.textContent = label || ''
  }
  function showError(text) {
    setBusy(false)
    errorEl.textContent = text
    errorEl.hidden = false
  }
  function done() {
    setBusy(true, 100, T('room.videoAdded'))
    // The socket event reloads every viewer; this covers a missed event.
    setTimeout(function () {
      location.reload()
    }, 1500)
  }
  function pollJob(jobId) {
    var errors = 0
    var tick = function () {
      api('GET', '/api/rooms/download/' + encodeURIComponent(jobId))
        .then(function (job) {
          errors = 0
          if (job.status === 'done') return done()
          if (job.status === 'error') return showError(window.errText({ message: job.error || 'download_failed' }))
          var pct = typeof job.percent === 'number' ? Math.round(job.percent) : 0
          setBusy(true, pct, job.percent == null ? T('web.processing') : pct + '%')
          setTimeout(tick, 1500)
        })
        .catch(function (err) {
          if (++errors >= 5) return showError(window.errText(err))
          setTimeout(tick, 3000)
        })
    }
    tick()
  }
  /** Sends `body` (JSON) and follows its job, if any. */
  function send(body) {
    errorEl.hidden = true
    setBusy(true, 0, T('web.processing'))
    return api('POST', base, body)
      .then(function (d) {
        if (d && d.jobId) pollJob(d.jobId)
        else done()
      })
      .catch(function (err) {
        showError(window.errText(err))
      })
  }

  openBtn.addEventListener('click', function () {
    sheet.showModal()
    loadSources()
  })
  sheet.querySelector('[data-close]').addEventListener('click', function () {
    sheet.close()
  })

  sheet.querySelectorAll('[data-av-mode]').forEach(function (chip) {
    chip.addEventListener('click', function () {
      if (busy) return
      mode = chip.getAttribute('data-av-mode')
      sheet.querySelectorAll('[data-av-mode]').forEach(function (c) {
        c.classList.toggle('is-active', c === chip)
      })
      urlInput.hidden = mode !== 'link' && mode !== 'youtube' && mode !== 'stream'
      urlInput.placeholder = mode === 'youtube' ? 'https://youtube.com/watch?v=…' : 'https://…'
      magnetInput.hidden = mode !== 'magnet'
      fileInput.hidden = mode !== 'file'
      errorEl.hidden = true
    })
  })

  addBtn.addEventListener('click', function () {
    if (busy) return
    errorEl.hidden = true
    if (mode === 'link' || mode === 'youtube' || mode === 'stream') {
      var link = urlInput.value.trim()
      if (!/^https?:\/\//i.test(link)) return showError(T('room.episodeNeedSource'))
      var type = mode === 'youtube' ? 'youtube' : mode === 'stream' ? 'stream' : 'download'
      return send({ roomType: type, videoUrl: link })
    }
    if (mode === 'magnet') {
      var magnet = magnetInput.value.trim()
      if (!/^magnet:\?/i.test(magnet)) return showError(T('room.episodeNeedSource'))
      return send({ roomType: 'torrent', magnet: magnet })
    }
    var file = fileInput.files && fileInput.files[0]
    if (!file) return showError(T('room.episodeNeedSource'))
    var data = new FormData()
    data.append('video', file)
    setBusy(true, 0, '0%')
    var xhr = new XMLHttpRequest()
    xhr.open('POST', base)
    xhr.setRequestHeader('Accept', 'application/json')
    xhr.setRequestHeader('X-WP-Web', '1')
    xhr.setRequestHeader('x-device-id', window.deviceId())
    xhr.upload.addEventListener('progress', function (evt) {
      if (!evt.lengthComputable) return
      var pct = Math.round((evt.loaded / evt.total) * 100)
      setBusy(true, pct, pct >= 100 ? T('web.processing') : pct + '%')
    })
    xhr.addEventListener('load', function () {
      var body = {}
      try {
        body = JSON.parse(xhr.responseText)
      } catch (e) {}
      if (xhr.status >= 200 && xhr.status < 300 && body.success !== false) return done()
      showError(xhr.status === 413 ? T('web.errTooLarge') : window.errText({ message: body.message || 'request_failed' }))
    })
    xhr.addEventListener('error', function () {
      showError(T('room.networkError'))
    })
    xhr.send(data)
  })

  /* ---- Link sources (same buttons as the title page) ------------------------ */

  var sources = null
  var isSeries = window.ROOM_CATEGORY === 'series'
  function loadSources() {
    if (!sourcesBox || sources || !window.Catalog) return
    window.Catalog.sources.list(isSeries ? 'series' : 'movie').then(
      function (list) {
        sources = list || []
        sourcesBox.innerHTML = sources.length
          ? sources
              .map(function (src, i) {
                return '<button class="btn" type="button" data-av-src="' + i + '">' + icon(src.icon || 'link') + ' ' + esc(src.label) + '</button>'
              })
              .join('')
          : ''
        sourcesBox.hidden = !sources.length
        var title = sheet.querySelector('.av-sources-title')
        if (title) title.hidden = !sources.length
      },
      function () {
        sourcesBox.innerHTML = ''
      }
    )
  }
  if (sourcesBox) {
    sourcesBox.addEventListener('click', function (e) {
      var b = e.target.closest('[data-av-src]')
      if (!b || busy) return
      var src = sources[Number(b.getAttribute('data-av-src'))]
      // The source sheets open as their own dialogs; close ours under them.
      sheet.close()
      window.Catalog.pickSource(src, {
        title: window.ROOM_NAME,
        year: '',
        isSeries: isSeries,
        category: isSeries ? 'series' : 'movies',
        imdbId: window.ROOM_IMDB || null,
        poster: null,
        episodes: [],
        onPicked: function (r) {
          if (streamOnly) {
            sheet.showModal()
            if (r.kind === 'magnet') return showError(window.errText({ message: 'room_stream_only' }))
            var ref = window.Catalog.streamRefOf(r)
            return send({ roomType: 'stream', videoUrl: r.url, streamSource: ref ? ref.source : null, streamRef: ref ? ref.ref : null })
          }
          if (r.kind === 'magnet') {
            sheet.showModal()
            return send({ roomType: 'torrent', magnet: r.url })
          }
          window.Catalog.askStreamOrDownload(r).then(function (how) {
            if (!how) return
            sheet.showModal()
            if (how === 'download') return send({ roomType: 'download', videoUrl: r.url })
            var sr = window.Catalog.streamRefOf(r)
            send({ roomType: 'stream', videoUrl: r.url, streamSource: sr ? sr.source : null, streamRef: sr ? sr.ref : null })
          })
        },
      })
    })
  }
})()
