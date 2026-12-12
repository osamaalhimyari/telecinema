/* ==========================================================================
   Create room — the app's CreateRoomPage on the website.

   Sources (like the app): Magnet / Torrent (streamed), Download from link
   (a direct link or a magnet — the server downloads it), YouTube (streamed),
   Telegram post (sent as a download), Upload a file, Play locally.

   Pre-fill from the query string (shared with the Browse pages):
     groupId, name, type (torrent|download|upload|local|youtube), magnet,
     videoUrl, youtubeUrl, category, imdbId, thumbnail, maxHeight

   Link downloads and torrents return a job id that is polled for progress;
   they also show in the operations panel (operations.js), as do uploads.
   ========================================================================== */

;(function () {
  'use strict'

  var form = document.getElementById('createForm')
  if (!form) return

  var CATEGORIES = ['movies', 'series', 'anime', 'sports', 'music', 'gaming', 'news', 'other']
  var MAX_REACTIONS = 8
  /** The app's fallback when the catalogue marks no defaults. */
  var FALLBACK_REACTIONS = ['👍', '👎', '😂', '❤️', '🔥', '😮', '😢', '😑']
  var LAST_GROUP_KEY = 'wp_last_group_id'
  var POLL_INTERVAL = 800
  var MAX_POLL_ERRORS = 6

  var $ = function (id) {
    return document.getElementById(id)
  }
  var groupSelect = $('groupId')
  var nameInput = $('name')
  var magnetInput = $('magnetInput')
  var downloadInput = $('downloadInput')
  var youtubeInput = $('youtubeInput')
  var streamInput = $('streamInput')
  var telegramInput = $('telegramInput')
  var fileInput = $('video')
  var dropzone = $('dropzone')
  var dropzoneText = $('dropzoneText')
  var passwordInput = $('password')
  var passwordToggle = $('passwordToggle')
  var typePicker = $('typePicker')
  var typeRadios = typePicker.querySelectorAll('input[name="roomType"]')
  var typePanels = document.querySelectorAll('[data-type-panel]')
  var submitBtn = $('submitBtn')
  var progress = $('uploadProgress')
  var progressBar = progress.querySelector('.upload-progress-bar')
  var progressFill = $('uploadProgressFill')
  var progressTitle = $('uploadProgressTitle')
  var progressLabel = $('uploadProgressLabel')
  var formError = $('formError')

  var params = new URLSearchParams(location.search)
  var extra = {
    imdbId: (params.get('imdbId') || '').trim(),
    thumbnail: (params.get('thumbnail') || '').trim(),
    maxHeight: (params.get('maxHeight') || '').trim(),
    // A stream picked from a source script: the server runs the script again from this ref.
    streamSource: (params.get('streamSource') || '').trim(),
    streamRef: params.get('streamRef') || '',
  }
  // The server only accepts a real http(s) poster URL.
  if (!/^https?:\/\//i.test(extra.thumbnail)) extra.thumbnail = ''
  if (!/^\d+$/.test(extra.maxHeight)) extra.maxHeight = ''

  /* ---- Group: query → last used → the only group --------------------------- */

  function hasGroup(id) {
    return !!id && !!groupSelect.querySelector('option[value="' + String(id).replace(/"/g, '') + '"]')
  }
  ;(function pickGroup() {
    var last = null
    try {
      last = localStorage.getItem(LAST_GROUP_KEY)
    } catch (e) {}
    var candidates = [params.get('groupId'), last]
    for (var i = 0; i < candidates.length; i++) {
      if (hasGroup(candidates[i])) {
        groupSelect.value = candidates[i]
        break
      }
    }
    var real = groupSelect.querySelectorAll('option[value]:not([value=""])')
    if (!groupSelect.value && real.length === 1) groupSelect.value = real[0].value
    // Back goes to the chosen group's page (like the app's back arrow).
    var back = $('backLink')
    var from = params.get('groupId')
    if (back && hasGroup(from)) back.href = '/group/' + encodeURIComponent(from)
  })()

  /* ---- Source type ---------------------------------------------------------- */

  function currentType() {
    var checked = typePicker.querySelector('input[name="roomType"]:checked')
    return checked ? checked.value : 'torrent'
  }

  function setType(type) {
    typeRadios.forEach(function (r) {
      r.checked = r.value === type
    })
    applyType()
  }

  function applyType() {
    var type = currentType()
    typePanels.forEach(function (panel) {
      panel.hidden = panel.getAttribute('data-type-panel') !== type
    })
    typeRadios.forEach(function (radio) {
      radio.parentElement.classList.toggle('is-active', radio.checked)
    })
  }

  typeRadios.forEach(function (radio) {
    radio.addEventListener('change', applyType)
  })

  /* ---- Pre-fill (app order: magnet → torrent, videoUrl → download,
          youtubeUrl → youtube; an explicit `type` wins) ----------------------- */

  function prefill() {
    var name = params.get('name')
    if (name) nameInput.value = name.slice(0, 80)
    var magnet = (params.get('magnet') || '').trim()
    var videoUrl = (params.get('videoUrl') || '').trim()
    var youtubeUrl = (params.get('youtubeUrl') || '').trim()
    var type = null
    if (magnet) {
      magnetInput.value = magnet
      type = 'torrent'
    }
    if (videoUrl) {
      downloadInput.value = videoUrl
      type = 'download'
    }
    if (youtubeUrl) {
      youtubeInput.value = youtubeUrl
      type = 'youtube'
    }
    var wanted = params.get('type')
    if (wanted === 'stream' && streamInput) {
      type = 'stream'
      if (videoUrl) streamInput.value = videoUrl
    }
    if (['torrent', 'download', 'upload', 'local', 'youtube'].indexOf(wanted) >= 0) {
      type = wanted
      // A magnet for a full server download goes in the download field.
      if (wanted === 'download' && magnet && !videoUrl) downloadInput.value = magnet
      if (wanted === 'youtube' && !youtubeUrl && videoUrl) youtubeInput.value = videoUrl
    }
    setType(type || 'torrent')
    var category = params.get('category')
    if (CATEGORIES.indexOf(category) >= 0) setCategory(category)
  }

  /* ---- Category chips (single select, tap again to clear) ------------------- */

  var category = null
  var chips = document.querySelectorAll('#categoryChips [data-category]')
  function setCategory(value) {
    category = category === value ? null : value
    chips.forEach(function (c) {
      c.classList.toggle('is-active', c.getAttribute('data-category') === category)
      c.setAttribute('aria-pressed', c.getAttribute('data-category') === category ? 'true' : 'false')
    })
  }
  chips.forEach(function (c) {
    c.addEventListener('click', function () {
      setCategory(c.getAttribute('data-category'))
    })
  })

  /* ---- Copy buttons ---------------------------------------------------------- */

  document.querySelectorAll('[data-copy-for]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var text = ($(btn.getAttribute('data-copy-for')).value || '').trim()
      if (!text || !navigator.clipboard) return
      navigator.clipboard.writeText(text).then(function () {
        toast(T('app.copied'))
      })
    })
  })

  prefill()

  /* ---- Password show / hide --------------------------------------------------- */

  passwordToggle.addEventListener('click', function () {
    var hidden = passwordInput.type === 'password'
    passwordInput.type = hidden ? 'text' : 'password'
    passwordToggle.textContent = hidden ? T('web.hide') : T('web.show')
  })

  /* ---- Files ------------------------------------------------------------------ */

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B'
    var units = ['KB', 'MB', 'GB']
    var i = -1
    do {
      bytes /= 1024
      i++
    } while (bytes >= 1024 && i < units.length - 1)
    return bytes.toFixed(1) + ' ' + units[i]
  }

  /** 42 → "42s", 95 → "1m 35s", 3725 → "1h 2m". */
  function formatDuration(seconds) {
    if (!isFinite(seconds) || seconds < 0) return '…'
    seconds = Math.round(seconds)
    if (seconds < 60) return seconds + 's'
    if (seconds < 3600) {
      var m = Math.floor(seconds / 60)
      var s = seconds % 60
      return s === 0 ? m + 'm' : m + 'm ' + s + 's'
    }
    var h = Math.floor(seconds / 3600)
    var rm = Math.floor((seconds % 3600) / 60)
    return rm === 0 ? h + 'h' : h + 'h ' + rm + 'm'
  }

  function showFile(file) {
    dropzone.classList.toggle('has-file', !!file)
    dropzoneText.textContent = file ? file.name + ' — ' + formatSize(file.size) : T('web.dropVideo')
  }
  fileInput.addEventListener('change', function () {
    showFile(fileInput.files[0])
  })
  ;['dragenter', 'dragover'].forEach(function (evt) {
    dropzone.addEventListener(evt, function (e) {
      e.preventDefault()
      dropzone.classList.add('is-dragover')
    })
  })
  ;['dragleave', 'drop'].forEach(function (evt) {
    dropzone.addEventListener(evt, function (e) {
      e.preventDefault()
      dropzone.classList.remove('is-dragover')
    })
  })
  dropzone.addEventListener('drop', function (e) {
    var files = e.dataTransfer && e.dataTransfer.files
    if (files && files.length) {
      fileInput.files = files
      showFile(files[0])
    }
  })

  // Play locally: pick a file on this device (uploaded only when "Also upload"
  // is ticked). Remembered for the room so the creator's copy plays right away.
  var localPick = $('localPick')
  var localPickText = $('localPickText')
  var localUpload = $('localUpload')
  var localPicked = null
  localPick.addEventListener('click', function () {
    if (!window.LocalMedia) return
    window.LocalMedia.pick().then(function (picked) {
      if (!picked) return
      localPicked = picked
      localPick.classList.add('has-file')
      localPickText.textContent = picked.file.name + ' — ' + formatSize(picked.file.size)
    })
  })

  /* ---- Reactions: the admin's emoji catalogue (GET /api/emojis) -------------- */

  var emojiGrid = $('emojiGrid')
  var emojiSelected = $('emojiSelected')
  var emojiToggle = $('emojiToggle')
  var reactionCount = $('reactionCount')
  var selectedEmojis = FALLBACK_REACTIONS.slice()

  function renderReactions() {
    reactionCount.textContent = selectedEmojis.length
    emojiSelected.innerHTML = ''
    if (!selectedEmojis.length) {
      emojiSelected.innerHTML = '<span class="field-hint">' + esc(T('app.chooseReactions')) + '</span>'
    }
    selectedEmojis.forEach(function (emoji) {
      var el = document.createElement('button')
      el.type = 'button'
      el.className = 'emoji-selected-item'
      el.innerHTML = esc(emoji) + '<small aria-hidden="true">' + icon('x') + '</small>'
      el.addEventListener('click', function () {
        toggleEmoji(emoji)
      })
      emojiSelected.appendChild(el)
    })
    emojiGrid.querySelectorAll('.emoji-opt').forEach(function (btn) {
      btn.classList.toggle('is-selected', selectedEmojis.indexOf(btn.getAttribute('data-emoji')) >= 0)
    })
  }

  function toggleEmoji(emoji) {
    var i = selectedEmojis.indexOf(emoji)
    if (i >= 0) selectedEmojis.splice(i, 1)
    else if (selectedEmojis.length < MAX_REACTIONS) selectedEmojis.push(emoji)
    else toast(T('app.chooseReactions'))
    renderReactions()
  }

  function renderCatalog(emojis) {
    var sections = {}
    var order = []
    emojis.forEach(function (e) {
      if (!e || !e.enabled || !e.emoji) return
      var key = String(e.category || '').trim() || 'Other'
      if (!sections[key]) {
        sections[key] = []
        order.push(key)
      }
      sections[key].push(e.emoji)
    })
    var showHeadings = order.length > 1
    emojiGrid.innerHTML = order
      .map(function (key) {
        return (
          (showHeadings ? '<div class="emoji-section-title">' + esc(key) + '</div>' : '') +
          '<div class="emoji-section">' +
          sections[key]
            .map(function (emoji) {
              return '<button class="emoji-opt" type="button" data-emoji="' + esc(emoji) + '">' + esc(emoji) + '</button>'
            })
            .join('') +
          '</div>'
        )
      })
      .join('')
    if (!order.length) emojiGrid.innerHTML = ''
  }

  emojiGrid.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('.emoji-opt')
    if (btn) toggleEmoji(btn.getAttribute('data-emoji'))
  })
  emojiToggle.addEventListener('click', function () {
    emojiGrid.hidden = !emojiGrid.hidden
    emojiToggle.setAttribute('aria-expanded', emojiGrid.hidden ? 'false' : 'true')
    emojiToggle.classList.toggle('is-open', !emojiGrid.hidden)
  })

  renderReactions()
  api('GET', '/api/emojis')
    .then(function (d) {
      var emojis = (d && d.emojis) || []
      renderCatalog(emojis)
      var defaults = emojis
        .filter(function (e) {
          return e.enabled && e.isDefault
        })
        .map(function (e) {
          return e.emoji
        })
      selectedEmojis = (defaults.length ? defaults : FALLBACK_REACTIONS).slice(0, MAX_REACTIONS)
      renderReactions()
    })
    .catch(function () {
      // No catalogue: offer the fallback set only.
      renderCatalog(
        FALLBACK_REACTIONS.map(function (e) {
          return { emoji: e, enabled: true }
        })
      )
      renderReactions()
    })

  /* ---- Progress ------------------------------------------------------------------ */

  function showError(message) {
    formError.textContent = message
    formError.hidden = false
  }

  function setBusy(busy, title) {
    submitBtn.disabled = busy
    form.classList.toggle('is-busy', busy)
    progress.hidden = !busy
    progressTitle.textContent = title || ''
  }

  /** `percent` null → indeterminate bar with bytes received (unknown size). */
  function renderProgress(percent, bytesDone, etaSeconds) {
    var head
    if (typeof percent === 'number') {
      progressBar.classList.remove('is-indeterminate')
      progressFill.style.width = percent + '%'
      head = percent + '%'
    } else {
      progressBar.classList.add('is-indeterminate')
      progressFill.style.width = ''
      head = bytesDone ? formatSize(bytesDone) : '…'
    }
    progressLabel.textContent =
      isFinite(etaSeconds) && etaSeconds > 0 ? head + ' · ' + T('web.timeLeft', { time: formatDuration(etaSeconds) }) : head
  }

  function reset(message) {
    setBusy(false)
    progressBar.classList.remove('is-indeterminate')
    progressFill.style.width = '0%'
    progressLabel.textContent = '0%'
    if (message) showError(message)
  }

  /** A server error key (`torrent_timeout`) in the page language, else `fallback`. */
  function keyText(key, fallback) {
    if (key) {
      var k =
        'app.' +
        String(key).replace(/_([a-z])/g, function (_, c) {
          return c.toUpperCase()
        })
      if (window.I18N && window.I18N[k]) return window.I18N[k]
    }
    return fallback || T('app.errorUnknown')
  }

  /** Samples (time, bytes) over a short window and estimates time left. */
  function rateTracker() {
    var samples = []
    return function (bytes, total) {
      var now = Date.now()
      samples.push({ ts: now, bytes: bytes })
      while (samples.length > 1 && now - samples[0].ts > 8000) samples.shift()
      if (!total || samples.length < 2 || bytes >= total) return null
      var dt = (samples[samples.length - 1].ts - samples[0].ts) / 1000
      var db = samples[samples.length - 1].bytes - samples[0].bytes
      return dt > 0 && db > 0 ? (total - bytes) / (db / dt) : null
    }
  }

  /* ---- Download / torrent job poll ----------------------------------------------- */

  function pollJob(jobId, type) {
    var errorCount = 0
    var eta = rateTracker()
    function tick() {
      fetch('/rooms/download/' + encodeURIComponent(jobId), {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      })
        .then(function (res) {
          return res.json()
        })
        .then(function (job) {
          errorCount = 0
          if (job.status === 'done' && job.redirectTo) {
            renderProgress(100)
            location.href = job.redirectTo
            return
          }
          if (job.status === 'error') {
            reset(keyText(job.errorKey, job.error))
            if (window.WPOps) window.WPOps.refresh()
            return
          }
          if (type === 'torrent') renderProgress(null, 0)
          else
            renderProgress(
              job.percent,
              job.bytesDownloaded,
              typeof job.bytesDownloaded === 'number' ? eta(job.bytesDownloaded, job.totalBytes) : null
            )
          setTimeout(tick, POLL_INTERVAL)
        })
        .catch(function () {
          if (++errorCount >= MAX_POLL_ERRORS) return reset(T('web.errLostContact'))
          setTimeout(tick, POLL_INTERVAL)
        })
    }
    tick()
  }

  /* ---- Submit --------------------------------------------------------------------- */

  function validate(type) {
    if (!groupSelect.value) return T('app.chooseGroup')
    if (nameInput.value.trim().length < 2) return T('web.errName')
    if (type === 'torrent' && !/^magnet:/i.test(magnetInput.value.trim())) return T('web.errMagnet')
    if (type === 'download' && !/^(https?:\/\/|magnet:)/i.test(downloadInput.value.trim())) return T('web.errDownload')
    if (type === 'stream' && !/^https?:\/\//i.test(streamInput.value.trim())) return T('app.streamBadLink')
    if (type === 'youtube') {
      var y = youtubeInput.value.trim().toLowerCase()
      if (!/^https?:\/\//.test(y) || !(y.indexOf('youtube.com') >= 0 || y.indexOf('youtu.be') >= 0)) return T('web.errYoutube')
    }
    if (type === 'telegram') {
      var tg = telegramInput.value.trim().toLowerCase()
      if (!/^https?:\/\//.test(tg) || !(tg.indexOf('t.me/') >= 0 || tg.indexOf('telegram.me/') >= 0)) return T('web.errTelegram')
    }
    if (type === 'upload' && !(fileInput.files && fileInput.files.length)) return T('app.pickVideo')
    if (type === 'local' && !localPicked) return T('app.pickVideo')
    var pw = passwordInput.value.trim()
    if (pw && pw.length < 4) return T('web.errPassword')
    return null
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault()
    formError.hidden = true
    var type = currentType()
    var problem = validate(type)
    if (problem) return showError(problem)

    try {
      localStorage.setItem(LAST_GROUP_KEY, groupSelect.value)
    } catch (err) {}

    var csrf = form.querySelector('input[name="_csrf"]')
    var data = new FormData()
    if (csrf) data.append('_csrf', csrf.value)
    data.append('groupId', groupSelect.value)
    data.append('name', nameInput.value.trim())
    var pw = passwordInput.value.trim()
    if (pw) data.append('password', pw)
    if (selectedEmojis.length) data.append('reactions', JSON.stringify(selectedEmojis))
    if (category) data.append('category', category)
    if (extra.imdbId) data.append('imdbId', extra.imdbId)
    if (extra.thumbnail) data.append('thumbnail', extra.thumbnail)

    // Only the selected source's field is sent (a leftover magnet in another
    // panel must not change what the server does).
    var roomType = type
    if (type === 'torrent') data.append('magnet', magnetInput.value.trim())
    if (type === 'download') {
      var link = downloadInput.value.trim()
      // A magnet here is downloaded fully by the server, like the app.
      data.append(/^magnet:/i.test(link) ? 'magnet' : 'videoUrl', link)
      if (extra.maxHeight) data.append('maxHeight', extra.maxHeight)
    }
    if (type === 'youtube') data.append('videoUrl', youtubeInput.value.trim())
    if (type === 'stream') {
      var streamLink = streamInput.value.trim()
      data.append('videoUrl', streamLink)
      // The ref only belongs to the link it came with; an edited link is a pasted one.
      if (extra.streamSource && extra.streamRef && streamLink === (params.get('videoUrl') || '').trim()) {
        data.append('streamSource', extra.streamSource)
        data.append('streamRef', extra.streamRef)
      }
    }
    if (type === 'telegram') {
      roomType = 'download'
      data.append('videoUrl', telegramInput.value.trim())
    }
    data.append('roomType', roomType)
    var localSendsFile = type === 'local' && localUpload.checked
    if (type === 'upload') data.append('video', fileInput.files[0], fileInput.files[0].name)
    if (localSendsFile) data.append('video', localPicked.file, localPicked.file.name)
    var sendsFile = type === 'upload' || localSendsFile

    var xhr = new XMLHttpRequest()
    xhr.open('POST', form.action)
    xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest')
    xhr.setRequestHeader('Accept', 'application/json')
    xhr.setRequestHeader('x-device-id', window.deviceId())

    var opId = null
    var canceled = false
    if (sendsFile) {
      setBusy(true, T('app.uploadingVideo'))
      renderProgress(0)
      opId = 'upload-' + Date.now()
      if (window.WPOps) {
        window.WPOps.beginUpload(opId, nameInput.value.trim(), function () {
          canceled = true
          xhr.abort()
        })
      }
    } else if (type === 'torrent') {
      setBusy(true, T('app.preparingTorrent'))
      renderProgress(null, 0)
    } else if (type === 'local') {
      setBusy(true, T('app.preparingLocalCopy'))
      renderProgress(null, 0)
    } else if (roomType === 'download') {
      setBusy(true, T('app.downloadingVideo'))
      renderProgress(null, 0)
    } else {
      setBusy(true, T('web.creating'))
      renderProgress(null, 0)
    }

    var uploadEta = rateTracker()
    xhr.upload.addEventListener('progress', function (evt) {
      if (!evt.lengthComputable || !sendsFile) return
      var pct = Math.round((evt.loaded / evt.total) * 100)
      renderProgress(pct, evt.loaded, uploadEta(evt.loaded, evt.total))
      if (pct >= 100) progressLabel.textContent = T('web.processing')
      if (window.WPOps && opId) window.WPOps.updateUpload(opId, evt.loaded, evt.total)
    })

    xhr.addEventListener('load', function () {
      var body = {}
      try {
        body = JSON.parse(xhr.responseText)
      } catch (err) {}

      if (xhr.status >= 200 && xhr.status < 300) {
        if (opId && window.WPOps) window.WPOps.finishUpload(opId)
        // Play locally — keep the creator's copy for the room first, like the
        // app's "Preparing local copy…", so it plays right away.
        if (body.redirectTo && type === 'local') {
          var roomSlug = decodeURIComponent(body.redirectTo.split('/').pop() || '')
          setBusy(true, T('app.preparingLocalCopy'))
          renderProgress(null, 0)
          window.LocalMedia.save(roomSlug, localPicked).then(function () {
            location.href = body.redirectTo
          })
          return
        }
        if (body.redirectTo) {
          location.href = body.redirectTo
          return
        }
        if (body.jobId) {
          if (window.WPOps) window.WPOps.refresh()
          pollJob(body.jobId, type)
          return
        }
      }

      var message =
        body.error ||
        body.message ||
        (body.errors && body.errors[0] && body.errors[0].message) ||
        (xhr.status === 413 ? T('web.errTooLarge') : T('app.errorRequestFailed'))
      if (opId && window.WPOps) window.WPOps.failUpload(opId, message)
      reset(message)
    })

    xhr.addEventListener('error', function () {
      if (opId && window.WPOps) window.WPOps.failUpload(opId, 'errorNoInternet')
      reset(T('web.errNetwork'))
    })
    xhr.addEventListener('abort', function () {
      reset(canceled ? T('app.operationCanceled') : null)
    })

    xhr.send(data)
  })
})()
