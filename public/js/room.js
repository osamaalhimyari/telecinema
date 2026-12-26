/* ==========================================================================
   TeleCinema — room client
   --------------------------------------------------------------------------
   Owns the synchronized player: it relays local control actions to the
   server and applies remote "sync" events to the <video> element, while
   keeping the custom controls bar in step with playback.
   ========================================================================== */

;(function () {
  'use strict'

  var socket = io({ auth: { token: window.WS_TOKEN || '' } })
  var slug = window.ROOM_SLUG

  /*
   * Where cameras and live voice go: this server's socket, or a media helper
   * (another small server) that the server names in `media_server`. The
   * events and the ids are the same on both, so the camera and voice code
   * only talks to `media` and never needs to know which one is in use.
   *
   *   media_server { url, ticket }  -> connect to that helper and use it
   *   media_server { url: null }    -> use this server's socket again
   *
   * A helper that cannot be reached is reported with `media_lost`; the server
   * answers with another `media_server`.
   */
  var media = (function () {
    var handlers = {} // event -> [fn]
    var switchFns = []
    var helper = null
    var helperUrl = null
    var fails = 0
    var lostTimer = null
    var active = { mic: false, cam: false }
    var camRules = { enabled: true, max: 4 }

    function target() {
      return helper || socket
    }
    function fire(ev, data) {
      ;(handlers[ev] || []).forEach(function (fn) {
        try {
          fn(data)
        } catch (e) {}
      })
    }
    function switched() {
      switchFns.forEach(function (fn) {
        try {
          fn()
        } catch (e) {}
      })
    }
    function closeHelper() {
      var h = helper
      helper = null
      if (h) {
        h.off()
        h.disconnect()
      }
    }
    /* Tell the server (once a second at most) that the helper is out of reach. */
    function lost(url) {
      if (lostTimer) return
      lostTimer = setTimeout(function again() {
        lostTimer = null
        if (helperUrl !== url || (helper && helper.connected)) return
        fails++
        if (socket.connected) socket.emit('media_lost', { url: url, hard: fails >= 3 })
        lostTimer = setTimeout(again, 4000)
      }, 1000)
    }

    socket.on('media_server', function (p) {
      var url = p && typeof p.url === 'string' && p.url ? p.url : null
      closeHelper()
      if (url !== helperUrl) fails = 0
      helperUrl = url
      // Whoever was announced on the old path is announced again on the new one.
      switched()
      if (!url) {
        fire('live_talkers', { items: [] })
        fire('cam_list', { enabled: camRules.enabled, max: camRules.max, items: [] })
        return
      }
      var h = io(url, { auth: { ticket: p.ticket }, transports: ['websocket'], reconnection: false, forceNew: true })
      helper = h
      Object.keys(handlers).forEach(function (ev) {
        handlers[ev].forEach(function (fn) {
          h.on(ev, fn)
        })
      })
      h.on('connect', function () {
        if (helper === h) fails = 0
      })
      h.on('connect_error', function () {
        if (helper === h) lost(url)
      })
      h.on('disconnect', function () {
        if (helper !== h) return
        switched()
        lost(url)
      })
    })

    /* After every (re)join the server forgot whether my camera or mic is on. */
    socket.on('live_talkers', function () {
      if (active.mic || active.cam) socket.emit('media_state', { active: true })
    })

    var api = {
      on: function (ev, fn) {
        ;(handlers[ev] = handlers[ev] || []).push(fn)
        socket.on(ev, fn)
        if (helper) helper.on(ev, fn)
      },
      /** Sends on the path in use; dropped while that path is not connected. */
      emit: function (ev, data) {
        var t = target()
        if (!t.connected) return
        if (data === undefined) t.emit(ev)
        else t.emit(ev, data)
      },
      connected: function () {
        return target().connected
      },
      /** Packets still waiting to go out on the path in use. */
      queued: function () {
        var engine = target().io && target().io.engine
        return engine && engine.writeBuffer ? engine.writeBuffer.length : 0
      },
      /** [fn] runs when the path changes or drops: forget everybody else's cameras and talk. */
      onSwitch: function (fn) {
        switchFns.push(fn)
      },
      /** My mic (`mic`) or camera (`cam`) went on or off. */
      setActive: function (kind, on) {
        var before = active.mic || active.cam
        active[kind] = !!on
        var now = active.mic || active.cam
        if (now !== before && socket.connected) socket.emit('media_state', { active: now })
      },
    }
    api.on('cam_list', function (p) {
      if (p) camRules = { enabled: !!p.enabled, max: p.max || camRules.max }
    })
    return api
  })()
  /**
   * `external` rooms render an iframe instead of our own `<video>`: there is
   * no element to control, no syncing to do. The voice + viewer-count code
   * paths still run; the video-specific blocks are gated on this flag.
   */
  var isExternal = window.ROOM_TYPE === 'external'

  var video = document.getElementById('video')
  var playPause = document.getElementById('playPause')
  var back10 = document.getElementById('back10')
  var fwd10 = document.getElementById('fwd10')
  var seek = document.getElementById('seek')
  var curTime = document.getElementById('curTime')
  var durTime = document.getElementById('durTime')
  var viewerCount = document.getElementById('viewerCount')
  var viewerCountFs = document.getElementById('viewerCountFs')
  var playGate = document.getElementById('playGate')
  var videoError = document.getElementById('videoError')
  var fullscreenBtn = document.getElementById('fullscreen')
  var micBtn = document.getElementById('micBtn')
  var voiceIndicator = document.getElementById('voiceIndicator')
  var voiceSpeakerName = document.getElementById('voiceSpeakerName')
  var player = document.getElementById('player')
  var controls = document.getElementById('controls')
  var topControls = document.getElementById('topControls')
  var deleteBtn = document.getElementById('deleteBtn')
  var deleteModal = document.getElementById('deleteModal')
  var cancelDelete = document.getElementById('cancelDelete')

  /* ------------------------------------------------------------------------
     window.Room — the bridge the room_*.js feature files use (soundboard,
     bookmarks, reactions, downloads, picture-in-picture). They load after
     this file, so every member below is filled in by the time they run.

       Room.on(event, fn) / Room.emit(event, data) — a tiny event bus:
         'chat'      a delivered or optimistic chat message {id, name, text, ts, mine, ...}
         'reaction'  {emoji, name, mine}  (sent and received)
         'presence'  [{id, name, userId, avatarUrl}]
         'notice'    {name, joined}  ("X joined / left")
         'speakers'  [socketId]  (who is talking right now)
     ------------------------------------------------------------------------ */
  var bus = {}
  var Room = (window.Room = {
    socket: socket,
    media: media,
    slug: slug,
    type: window.ROOM_TYPE,
    isExternal: isExternal,
    video: video,
    player: player,
    userId: window.USER_ID || '',
    /** Series rooms: the episode playing now (null = not a series). */
    episodeId: window.ROOM_EPISODE_ID || null,
    /**
     * Key of this room's on-device copies (saved download / local file):
     * per episode in series rooms, the plain slug otherwise.
     */
    mediaKey: function () {
      return Room.episodeId ? slug + '~ep' + Room.episodeId : slug
    },
    on: function (evt, fn) {
      ;(bus[evt] = bus[evt] || []).push(fn)
    },
    emit: function (evt, data) {
      ;(bus[evt] || []).slice().forEach(function (fn) {
        try {
          fn(data)
        } catch (e) {
          if (window.console) console.error(e)
        }
      })
    },
  })

  /** True while this client's live microphone is on (mic button toggled on). */
  var isTalking = false

  /**
   * True while we are applying a server "sync". It guards every video
   * mutation so the resulting UI events never echo a control back out.
   */
  var isSyncing = false

  /** The most recent sync payload — replayed when the autoplay gate clears. */
  var lastSync = null

  /**
   * "Play locally" rooms: this viewer's own timing offset in seconds (their
   * file may run slightly ahead/behind). The room timeline stays canonical —
   * incoming syncs add it, outgoing controls subtract it — so it never shifts
   * anyone else. Always 0 for every other room type.
   */
  var syncOffset = 0
  /**
   * Shows / hides the sync-offset control outside "Play locally" rooms: it is
   * offered only while this viewer plays their own attached copy of the file
   * (room_downloads.js). Hiding it also clears the offset. Wired below.
   */
  var setOffsetControl = function () {}

  /* ------------------------------------------------------------------------
     Hard-disable native controls; the volume is the viewer's own choice
     (Volume sheet: video 0-100 %, voice 0-200 %), kept on this device.
     ------------------------------------------------------------------------ */

  function readVolume(key, def, max) {
    var v = parseFloat(localStorage.getItem(key))
    return isFinite(v) ? Math.min(max, Math.max(0, v)) : def
  }
  var videoVolume = readVolume('tc_video_volume', 1, 1)
  var voiceVolume = readVolume('tc_voice_volume', 1, 2)
  var voiceGain = null // GainNode in front of the live-talk mixer

  if (video) {
    video.controls = false
    video.volume = videoVolume
    video.muted = false

    video.addEventListener('volumechange', function () {
      if (Math.abs(video.volume - videoVolume) > 0.001 || video.muted) {
        video.volume = videoVolume
        video.muted = false
      }
    })
  }

  function setVideoVolume(v) {
    videoVolume = Math.min(1, Math.max(0, v))
    localStorage.setItem('tc_video_volume', String(videoVolume))
    if (video) video.volume = videoVolume
  }
  function setVoiceVolume(v) {
    voiceVolume = Math.min(2, Math.max(0, v))
    localStorage.setItem('tc_voice_volume', String(voiceVolume))
    if (voiceGain) voiceGain.gain.value = voiceVolume
  }

  /* ------------------------------------------------------------------------
     Helpers
     ------------------------------------------------------------------------ */

  /**
   * Formats a duration in seconds as `m:ss` (under an hour) or
   * `h:mm:ss` (an hour or more). Padding follows the YouTube/VLC
   * convention: minutes stay single-digit until hours appear, then jump
   * to two digits so the columns line up.
   */
  function formatTime(seconds) {
    if (!isFinite(seconds) || seconds < 0) seconds = 0
    var h = Math.floor(seconds / 3600)
    var m = Math.floor((seconds % 3600) / 60)
    var s = Math.floor(seconds % 60)
    var ss = (s < 10 ? '0' : '') + s
    if (h > 0) {
      var mm = (m < 10 ? '0' : '') + m
      return h + ':' + mm + ':' + ss
    }
    return m + ':' + ss
  }

  /** Briefly raise the sync guard around a programmatic video mutation. */
  function withSyncGuard(mutate) {
    isSyncing = true
    try {
      mutate()
    } catch (e) {
      /* setting currentTime can throw before metadata loads — ignore */
    }
    setTimeout(function () {
      isSyncing = false
    }, 120)
  }

  function showGate() {
    playGate.classList.add('is-visible')
  }

  function hideGate() {
    playGate.classList.remove('is-visible')
  }

  /* ------------------------------------------------------------------------
     Applying state received from the server
     ------------------------------------------------------------------------ */

  /** Currently agreed-upon playback rate (1× by default). */
  var currentRate = 1

  function applyRate(rate) {
    rate = Number(rate)
    if (!isFinite(rate) || rate <= 0) rate = 1
    currentRate = rate
    if (video) {
      try {
        video.playbackRate = rate
      } catch (e) {
        /* some browsers refuse exotic rates — silently ignore */
      }
    }
    var speedBtn = document.getElementById('speedBtn')
    if (speedBtn) speedBtn.textContent = (rate === 1 ? '1' : String(rate)) + '×'
  }

  function applySync(state) {
    isSyncing = true

    if (state.playbackRate) applyRate(state.playbackRate)

    var target = (Number(state.currentTime) || 0) + syncOffset

    /**
     * When the room is playing, compensate for the network latency between
     * the server stamping the event and us receiving it. The room's
     * playback rate stretches that wall-clock gap into media time.
     */
    if (state.isPlaying && state.serverTime) {
      target += ((Date.now() - state.serverTime) / 1000) * currentRate
    }

    try {
      if (isFinite(target)) {
        video.currentTime = Math.max(0, target)
      }
    } catch (e) {
      /* currentTime not yet settable — the next sync will correct it */
    }

    if (state.isPlaying) {
      var playPromise = video.play()
      if (playPromise && playPromise.catch) {
        playPromise.catch(function (err) {
          // Only a genuine autoplay block — which needs a user gesture to
          // clear — should raise the "tap to play" gate. A seek (or a freshly
          // arrived sync) interrupts the pending play() with an AbortError, and
          // a streaming stall rejects too; those are transient and must NOT
          // flash the gate every time the viewer scrubs the timeline.
          if (err && err.name === 'NotAllowedError') showGate()
        })
      }
    } else {
      video.pause()
    }

    /**
     * Release the guard on the next tick so any seeked/play/pause events
     * triggered by the mutations above are still treated as "syncing".
     */
    setTimeout(function () {
      isSyncing = false
    }, 120)
  }

  socket.on('sync', function (state) {
    lastSync = state
    if (video) applySync(state)
    else if (isExternal) applyExternalSync(state)
  })

  /**
   * The room's playback rate was changed by someone. We get the freshly
   * timed `currentTime` along with it so a rate flip never causes a visible
   * jump on the other clients — apply the time first, then the new rate.
   */
  socket.on('rate_changed', function (state) {
    if (!state) return
    if (video) {
      isSyncing = true
      try {
        if (typeof state.currentTime === 'number') {
          var t = state.currentTime + syncOffset
          if (state.isPlaying && state.serverTime) {
            t += ((Date.now() - state.serverTime) / 1000) * Number(state.playbackRate || 1)
          }
          video.currentTime = Math.max(0, t)
        }
      } catch (e) {}
      applyRate(state.playbackRate)
      setTimeout(function () { isSyncing = false }, 120)
    } else {
      applyRate(state.playbackRate)
    }
  })

  socket.on('viewer_count', function (data) {
    if (data && typeof data.count === 'number') {
      viewerCount.textContent = data.count
      // Mirror it onto the in-player badge shown during fullscreen.
      if (viewerCountFs) viewerCountFs.textContent = data.count
    }
  })

  // The room was deleted by someone else — there is nothing left to watch.
  // The room got its video (empty room) or a fresh stream link: reload it.
  socket.on('room_video_ready', function () {
    location.reload()
  })

  socket.on('room_deleted', function () {
    window.location.href = '/'
  })

  // Someone with the "take everyone" privilege moved the room's viewers to
  // another room of the group: follow them.
  socket.on('room_transfer', function (p) {
    var target = p && typeof p.slug === 'string' ? p.slug : ''
    if (!/^[A-Za-z0-9_-]+$/.test(target)) return
    window.location.href = '/room/' + encodeURIComponent(target)
  })

  // Access changes made elsewhere (removed from the group, room moved to a
  // group you are not in, account blocked): leave with the reason.
  function leaveWith(message) {
    try { sessionStorage.setItem('wp_flash', message) } catch (e) {}
    window.location.href = '/'
  }
  socket.on('room_access_revoked', function () {
    leaveWith(T('room.accessRevoked'))
  })
  socket.on('room_access_denied', function () {
    leaveWith(T('app.noAccessMessage'))
  })
  socket.on('account_blocked', function () {
    leaveWith(T('app.accountBlocked'))
  })
  socket.on('room_moved', function (data) {
    if (data && typeof data.groupId === 'number') {
      window.ROOM_GROUP_ID = data.groupId
      var back = document.querySelector('.room-back')
      if (back) back.setAttribute('href', '/group/' + data.groupId)
    }
    if (window.showToast) showToast(T('app.roomMoved'), 'success')
  })
  // Free the viewer slot at once when the page closes (the app does the same).
  window.addEventListener('pagehide', function () {
    try { socket.emit('leave_room') } catch (e) {}
  })

  /**
   * "Wait for slow viewers" — the server tells us who (if anyone) is
   * currently buffering. While the list is non-empty the room is held
   * paused and we show a banner naming the offender(s). An empty list
   * clears the banner (and the server simultaneously sends a `sync`
   * that resumes playback).
   */
  socket.on('wait_state', function (data) {
    var users = data && Array.isArray(data.users) ? data.users : []
    renderWaitBanner(users)
    Room.emit('waiting', users)
  })

  function renderWaitBanner(users) {
    var banner = document.getElementById('waitBanner')
    var label = document.getElementById('waitBannerLabel')
    if (!banner || !label) return

    if (users.length === 0) {
      banner.classList.remove('is-visible')
      return
    }

    var imSlow = false
    for (var i = 0; i < users.length; i++) {
      if (users[i].id === socket.id) { imSlow = true; break }
    }

    if (imSlow && users.length === 1) {
      label.textContent = T('room.youSlow')
    } else if (users.length === 1) {
      label.textContent = T('room.oneSlow', { name: users[0].name })
    } else {
      var names = users.map(function (u) { return u.name }).join(', ')
      label.textContent = T('room.manySlow', { names: names })
    }
    banner.classList.add('is-visible')
  }

  socket.on('connect', function () {
    // Only auto-join the room if the overlay is NOT shown (returning
    // visitor with stored name and no password required).
    var dn = getDisplayName()
    if (dn) socket.emit('set_name', { name: dn })
    if (hasStoredName && !needsPassword) {
      socket.emit('join_room', { roomSlug: slug, media: 1 })
      // Re-send chat messages still waiting for delivery (server dedupes by clientId).
      Room.emit('joined')
    }
  })

  /* ------------------------------------------------------------------------
     Emitting local control actions
     ------------------------------------------------------------------------ */

  function emitControl(action, time) {
    // Broadcast in room time — undo this viewer's local offset.
    socket.emit('control', { action: action, currentTime: time - syncOffset })
  }

  if (video) {
    playPause.addEventListener('click', function () {
      if (isSyncing) return

      if (video.paused) {
        var playPromise = video.play()
        if (playPromise && playPromise.catch) playPromise.catch(function () {})
      } else {
        video.pause()
      }
      /* No emit here — the `play`/`pause` event listeners below broadcast
         the change. Routing every state flip through the video element
         means PiP, OS media keys, headphone buttons, and any other path
         that toggles playback also notifies the room. */
    })

    /** Seek to an absolute time, clamped to [0, duration], then broadcast it. */
    var seekTo = function (time) {
      var duration = video.duration || 0
      var clamped = Math.min(Math.max(0, time), duration || time)

      withSyncGuard(function () {
        video.currentTime = clamped
      })
      emitControl('seek', clamped)
    }

    back10.addEventListener('click', function () {
      seekTo((video.currentTime || 0) - 10)
    })

    fwd10.addEventListener('click', function () {
      seekTo((video.currentTime || 0) + 10)
    })

    /**
     * Scrubbing the seek bar. We commit the seek only when the user lets go
     * (`change`), not on every `input` tick: a streaming source (in-browser
     * torrent or the server stream) has to re-fetch data for each landing
     * point, so seeking on every pixel of the drag re-buffers dozens of times
     * and floods the room with `seek` events. During the drag we just move the
     * time label so the viewer still sees where they're heading.
     *
     * `input`/`change` fire only on real user interaction — programmatic
     * `seek.value` updates from the poll loop below do not trigger them.
     */
    var isScrubbing = false
    seek.addEventListener('input', function () {
      if (isSyncing) return
      isScrubbing = true
      curTime.textContent = formatTime(parseFloat(seek.value) || 0)
    })
    seek.addEventListener('change', function () {
      if (isSyncing) return
      isScrubbing = false
      seekTo(parseFloat(seek.value))
    })

    /* ----------------------------------------------------------------------
       UI poll — drive the seek bar from video.currentTime every 250ms.
       This intentionally avoids the video's own "timeupdate" event and never
       emits anything.
       ---------------------------------------------------------------------- */

    setInterval(function () {
      var duration = video.duration || 0
      var current = video.currentTime || 0

      // Don't fight the user while they are dragging the slider — leave both the
      // thumb and the time label showing their chosen target until they let go.
      if (duration > 0 && !isScrubbing && document.activeElement !== seek) {
        seek.value = String(current)
      }

      if (!isScrubbing) curTime.textContent = formatTime(current)
      durTime.textContent = formatTime(duration)
    }, 250)

    /* ----------------------------------------------------------------------
       Video element lifecycle
       ---------------------------------------------------------------------- */

    video.addEventListener('loadedmetadata', function () {
      seek.max = String(video.duration || 0)
      durTime.textContent = formatTime(video.duration)
      // A `sync` that arrived before the video could seek (the usual case right
      // after joining a room that's already mid-playback) silently fails to set
      // currentTime, leaving this client stuck at 0. Now that seeking works,
      // re-apply the latest room state so we jump to the shared position — and,
      // crucially, so we never later echo that stale 0 back and yank everyone to
      // the start. applySync runs under the sync guard, so this re-seek/play is
      // not broadcast to the room.
      if (lastSync) applySync(lastSync)
    })

    /**
     * Authoritative play/pause/seek listeners — fire for ANY path that
     * mutates the video (our custom button, the Picture-in-Picture
     * window's controls, OS media keys, headset buttons, etc.). We
     * broadcast the new state to the room unless we're currently
     * applying a server sync ourselves, in which case `isSyncing` is
     * raised and we skip the echo to avoid an infinite ping-pong.
     */
    video.addEventListener('play', function () {
      setIcon(playPause, 'pause')
      if (!isSyncing) emitControl('play', video.currentTime)
    })
    video.addEventListener('pause', function () {
      setIcon(playPause, 'play')
      if (!isSyncing) emitControl('pause', video.currentTime)
    })
    /**
     * `seeked` fires once a seek lands. Local seeks via our seek bar /
     * back10 / fwd10 already emit through `seekTo`, and they raise the
     * sync guard so this listener stays quiet for those. What this
     * listener catches is the PiP "skip backward/forward" controls and
     * any media-session seek action.
     */
    video.addEventListener('seeked', function () {
      if (!isSyncing) emitControl('seek', video.currentTime)
    })

    /* ----------------------------------------------------------------------
       Buffer reporter — drives the "wait for slow viewers" feature.

       The browser fires `waiting`/`stalled` when the video runs out of
       buffered data while trying to play, and `playing`/`canplay` when
       data flows again. We forward those state changes to the server
       so it can pause the whole room until everyone is loaded.

       A 1.5s debounce filters out micro-stalls that nobody would
       notice — we only flag real buffering, not the briefest hiccup.
       Recoveries are reported immediately for a snappy resume.
       ---------------------------------------------------------------------- */

    ;(function setupBufferReporter() {
      var BUFFER_DETECT_MS = 1500
      var stallTimer = null
      var reportedBuffering = false

      function reportBuffering(on) {
        if (on === reportedBuffering) return
        reportedBuffering = on
        socket.emit('buffer_state', { buffering: on })
      }

      function clearStallTimer() {
        if (stallTimer) {
          clearTimeout(stallTimer)
          stallTimer = null
        }
      }

      function onStall() {
        /* A user-initiated pause stalls the stream but isn't a network
           problem — only flag stalls while the video wants to play. */
        if (video.paused) return
        clearStallTimer()
        stallTimer = setTimeout(function () {
          reportBuffering(true)
        }, BUFFER_DETECT_MS)
      }

      function onRecover() {
        clearStallTimer()
        reportBuffering(false)
      }

      video.addEventListener('waiting', onStall)
      video.addEventListener('stalled', onStall)
      video.addEventListener('playing', onRecover)
      video.addEventListener('canplay', onRecover)
      /* A real user pause cancels any pending "still buffering" flag and
         clears one already in flight — pausing isn't a connection issue. */
      video.addEventListener('pause', function () {
        clearStallTimer()
        if (reportedBuffering) reportBuffering(false)
      })
    })()

    // Torrent rooms have a "preparing" overlay (upload/download rooms don't),
    // which doubles as the flag for "this is a torrent room".
    var videoPreparing = document.getElementById('videoPreparing')
    var isTorrentRoom = !!videoPreparing
    var torrentTries = 0
    var TORRENT_MAX_TRIES = 18
    var torrentRetryTimer = null

    function showPreparing() {
      if (videoPreparing) videoPreparing.classList.add('is-visible')
    }
    function hidePreparing() {
      if (videoPreparing) videoPreparing.classList.remove('is-visible')
    }

    /* ----------------------------------------------------------------------
       Hybrid torrent streaming
       ----------------------------------------------------------------------
       A torrent room first tries to stream peer-to-peer IN THE BROWSER via
       WebTorrent (over WebRTC), exactly like the mobile app streams on its own
       device — the server then only relays play/pause/seek sync, not the video
       bytes. Browsers can only reach WebRTC/WSS peers, though, so when none are
       found (most public magnets have none) we fall back to the server's
       /stream/:slug, which pulls from the full TCP/UDP swarm. The control sync
       and the rest of this file are identical either way: both sources end up
       as a range-supported `src` on the same <video>.

       Failing over to the server is never wrong — it just changes where the
       bytes come from — so anything that blocks in-browser playback (no peers,
       an unplayable codec, no service-worker support, an insecure origin) ends
       in useServerFallback(). */
    var torrentSource = null /* 'webtorrent' | 'server' */
    var wtClient = null
    var wtFallbackTimer = null
    /* How long to give web peers before assuming there are none and letting the
       server take over. Falling back early is cheap; waiting forever is not. */
    var WT_FALLBACK_MS = 12000
    /* Public WebRTC/WSS trackers, added to whatever the magnet carries so a
       magnet with only udp:// trackers can still discover browser peers (e.g.
       the Sintel demo, seeded over openwebtorrent). */
    var WT_WSS_TRACKERS = [
      'wss://tracker.openwebtorrent.com',
      'wss://tracker.webtorrent.dev',
      'wss://tracker.btorrent.xyz',
    ]
    var VIDEO_FILE_RE = /\.(mp4|m4v|webm|ogv|ogg|mov|mkv|avi)$/i

    function clearWtFallbackTimer() {
      if (wtFallbackTimer) {
        clearTimeout(wtFallbackTimer)
        wtFallbackTimer = null
      }
    }
    function destroyWtClient() {
      clearWtFallbackTimer()
      if (wtClient) {
        try { wtClient.destroy() } catch (e) {}
        wtClient = null
      }
    }

    /* Switch to the server stream. Idempotent — only the first call switches,
       so the fallback timer, a torrent error and a media error can all race to
       call it harmlessly. */
    function useServerFallback() {
      if (torrentSource === 'server') return
      torrentSource = 'server'
      destroyWtClient()
      torrentTries = 0
      showPreparing()
      var fallback = video.getAttribute('data-fallback') || ('/stream/' + slug)
      video.src = fallback
      video.load()
      var p = video.play()
      if (p && p.catch) p.catch(function () {})
    }

    /* Runs cb once the service worker that serves streamURL is active. */
    function whenSwActive(reg, cb) {
      var w = reg.active || reg.waiting || reg.installing
      if (!w || w.state === 'activated') return cb()
      w.addEventListener('statechange', function onState() {
        if (w.state === 'activated') {
          w.removeEventListener('statechange', onState)
          cb()
        }
      })
    }

    /* Attempt in-browser WebTorrent; defer to the server on any obstacle. */
    function startWebTorrent() {
      var magnet = video.getAttribute('data-magnet') || ''
      if (
        !magnet ||
        typeof window.WebTorrent !== 'function' ||
        !('serviceWorker' in navigator) ||
        !window.isSecureContext
      ) {
        useServerFallback()
        return
      }

      torrentSource = 'webtorrent'
      showPreparing()
      wtFallbackTimer = setTimeout(useServerFallback, WT_FALLBACK_MS)

      navigator.serviceWorker
        .register('/sw.min.js')
        .then(function (reg) {
          whenSwActive(reg, function () {
            if (torrentSource !== 'webtorrent') return /* already fell back */
            try {
              wtClient = new window.WebTorrent()
              wtClient.on('error', function () { useServerFallback() })
              wtClient.createServer({ controller: reg })
              wtClient.add(magnet, { announce: WT_WSS_TRACKERS }, function (torrent) {
                if (torrentSource !== 'webtorrent') return
                /* Largest video file, falling back to the largest file. */
                var file = null
                for (var i = 0; i < torrent.files.length; i++) {
                  var f = torrent.files[i]
                  if (VIDEO_FILE_RE.test(f.name) && (!file || f.length > file.length)) file = f
                }
                if (!file && torrent.files.length) file = torrent.files[0]
                if (!file) { useServerFallback(); return }
                try {
                  video.src = file.streamURL
                  video.load()
                  var p = video.play()
                  if (p && p.catch) p.catch(function () {})
                } catch (e) {
                  useServerFallback()
                }
              })
            } catch (e) {
              useServerFallback()
            }
          })
        })
        .catch(function () { useServerFallback() })
    }

    video.addEventListener('error', function () {
      /* The in-browser P2P source failed (e.g. an unplayable codec) — hand off
         to the server rather than treating it as a dead end. */
      if (torrentSource === 'webtorrent') {
        useServerFallback()
        return
      }
      // The server stream can briefly answer 503 while it finds seeders /
      // fetches metadata. Rather than flashing "video not found" on that
      // transient state, keep the "preparing" overlay and retry for up to ~90s
      // (the server's metadata window) before giving up. Upload/download rooms
      // aren't torrent rooms, so they fail fast as before.
      if (isTorrentRoom && torrentTries < TORRENT_MAX_TRIES) {
        torrentTries += 1
        videoError.classList.remove('is-visible')
        showPreparing()
        if (torrentRetryTimer) clearTimeout(torrentRetryTimer)
        torrentRetryTimer = setTimeout(function () {
          var base = (video.getAttribute('src') || '').split('?')[0]
          if (!base) return
          // Cache-bust so the browser re-requests instead of replaying the
          // failed 503 response.
          video.src = base + '?t=' + Date.now()
          video.load()
          var p = video.play()
          if (p && p.catch) p.catch(function () {})
        }, 5000)
        return
      }
      hidePreparing()
      // Stream rooms show their own notice (room_stream.js), after one refresh try.
      if (window.ROOM_TYPE === 'stream') return
      videoError.classList.add('is-visible')
    })
    video.addEventListener('canplay', function () {
      videoError.classList.remove('is-visible')
      hidePreparing()
      torrentTries = 0
      /* Playing — whichever source won, stop the P2P→server fallback timer. */
      clearWtFallbackTimer()
      if (torrentRetryTimer) {
        clearTimeout(torrentRetryTimer)
        torrentRetryTimer = null
      }
    })

    // Kick off hybrid streaming for torrent rooms (no `src` was set in the
    // template — we choose the source here).
    if (isTorrentRoom) startWebTorrent()

    /* ----------------------------------------------------------------------
       Saved copy (offline downloads, room_downloads.js): play a video file
       stored on this device instead of streaming, while staying in sync.
       The swap runs under the sync guard so the src change never echoes a
       play/pause/seek to the room; the latest room state is re-applied once
       the new source can seek.
       ---------------------------------------------------------------------- */

    var initialSrc = video.getAttribute('src') || ''
    /** The server URL of this room's video (what a download saves), or ''. */
    Room.streamUrl = function () {
      if (window.ROOM_TYPE === 'torrent') return video.getAttribute('data-fallback') || '/stream/' + slug
      if (window.ROOM_TYPE === 'local') return video.getAttribute('data-online') || ''
      if (window.ROOM_TYPE === 'upload' || window.ROOM_TYPE === 'download') return initialSrc
      return ''
    }
    Room.usingSavedCopy = false
    function swapSource(src) {
      isSyncing = true
      video.addEventListener('loadedmetadata', function onMeta() {
        video.removeEventListener('loadedmetadata', onMeta)
        if (lastSync) applySync(lastSync)
        else setTimeout(function () { isSyncing = false }, 120)
      })
      video.src = src
      video.load()
      // Never leave the guard stuck up if the new source fails to load.
      setTimeout(function () { isSyncing = false }, 5000)
    }
    Room.useLocalSource = function (url, opts) {
      Room.usingSavedCopy = true
      // The viewer's own file may run slightly ahead/behind the room's copy.
      setOffsetControl(!!(opts && opts.attached))
      if (isTorrentRoom) {
        torrentSource = 'saved'
        destroyWtClient()
        hidePreparing()
      }
      videoError.classList.remove('is-visible')
      var gate = document.getElementById('localGate')
      if (gate) gate.classList.remove('is-visible')
      swapSource(url)
    }
    Room.useStreamSource = function () {
      if (!Room.usingSavedCopy) return
      Room.usingSavedCopy = false
      setOffsetControl(false)
      if (isTorrentRoom) {
        torrentSource = null
        useServerFallback()
        return
      }
      if (window.ROOM_TYPE === 'local') {
        var online = video.getAttribute('data-online')
        if (online) swapSource(online)
        return
      }
      swapSource(initialSrc)
    }
    /**
     * Series rooms: the room switched episode. `src` is the new server file
     * ('' = none). Saved copies belong to the old episode, so stream again;
     * room_downloads.js / the local gate pick up a copy of the new one.
     */
    Room.setEpisodeSource = function (src) {
      Room.usingSavedCopy = false
      setOffsetControl(false)
      videoError.classList.remove('is-visible')
      if (window.ROOM_TYPE === 'local') {
        if (src) video.setAttribute('data-online', src)
        else video.removeAttribute('data-online')
        if (Room.reloadLocal) Room.reloadLocal()
        return
      }
      initialSrc = src
      if (src) swapSource(src)
      else {
        video.removeAttribute('src')
        video.load()
      }
    }

    /* ----------------------------------------------------------------------
       Play locally — the web twin of the app's local rooms. Each viewer
       supplies their own copy (never uploaded; remembered per room by
       window.LocalMedia), or streams the creator's optional online upload.
       Sync, chat and reactions flow over the socket exactly as for any room.
       ---------------------------------------------------------------------- */

    if (window.ROOM_TYPE === 'local') {
      ;(function () {
        var gate = document.getElementById('localGate')
        var gateBody = document.getElementById('localGateBody')
        var gateBusy = document.getElementById('localGateBusy')
        var gateError = document.getElementById('localGateError')
        var chooseBtn = document.getElementById('localChooseBtn')
        var onlineBtn = document.getElementById('localOnlineBtn')
        var replaceBtn = document.getElementById('replaceLocalBtn')
        var LM = window.LocalMedia
        var objectUrl = null
        if (!gate || !LM) return

        function setBusy(busy) {
          gate.classList.add('is-visible')
          gateBody.hidden = busy
          gateBusy.hidden = !busy
        }
        function showLocalGate(withError) {
          setBusy(false)
          gateError.hidden = !withError
        }
        function hideLocalGate() {
          gate.classList.remove('is-visible')
        }

        /** Plays a source, then pulls the room's state so we land in step. */
        function playSource(src) {
          hideLocalGate()
          video.addEventListener('loadedmetadata', function onMeta() {
            video.removeEventListener('loadedmetadata', onMeta)
            if (lastSync) socket.emit('join_room', { roomSlug: slug, media: 1 })
          })
          video.src = src
          video.load()
        }
        function playFile(file) {
          if (objectUrl) URL.revokeObjectURL(objectUrl)
          objectUrl = URL.createObjectURL(file)
          playSource(objectUrl)
        }
        function remembered(interactive) {
          return LM.load(Room.mediaKey()).then(function (entry) {
            return entry ? LM.fileFrom(entry, interactive) : null
          })
        }

        // Choose file: reuse the remembered copy (may ask the browser to
        // re-allow it), otherwise open the picker and remember the choice.
        chooseBtn.addEventListener('click', function () {
          gateError.hidden = true
          remembered(true).then(function (file) {
            if (file) return playFile(file)
            return LM.pick().then(function (picked) {
              if (!picked) return
              setBusy(true)
              return LM.save(Room.mediaKey(), picked).then(function () {
                playFile(picked.file)
              })
            })
          })
        })

        if (onlineBtn) {
          onlineBtn.addEventListener('click', function () {
            var online = video.getAttribute('data-online')
            if (online) playSource(online)
          })
        }

        // Replace local file: forget this device's copy and pick again.
        if (replaceBtn) {
          replaceBtn.addEventListener('click', function () {
            video.pause()
            LM.remove(Room.mediaKey()).then(function () {
              video.removeAttribute('src')
              video.load()
              if (objectUrl) {
                URL.revokeObjectURL(objectUrl)
                objectUrl = null
              }
              showLocalGate(false)
            })
          })
        }

        // A local file the browser can't play: forget it and ask for another.
        video.addEventListener('error', function () {
          if (!objectUrl || (video.getAttribute('src') || '') !== objectUrl) return
          videoError.classList.remove('is-visible')
          LM.remove(Room.mediaKey())
          showLocalGate(true)
        })

        // On entry: play the remembered copy straight away when readable,
        // otherwise raise the gate.
        setBusy(true)
        remembered(false).then(function (file) {
          if (file) playFile(file)
          else showLocalGate(false)
        })

        // Series rooms: a new episode — play this device's copy of it when one
        // is remembered, otherwise ask for the file again.
        Room.reloadLocal = function () {
          video.pause()
          video.removeAttribute('src')
          video.load()
          if (objectUrl) {
            URL.revokeObjectURL(objectUrl)
            objectUrl = null
          }
          if (onlineBtn) onlineBtn.hidden = !video.getAttribute('data-online')
          setBusy(true)
          remembered(false).then(function (file) {
            if (file) playFile(file)
            else showLocalGate(false)
          })
        }
      })()
    }

    /* ----------------------------------------------------------------------
       Sync offset (per viewer, never sent to the room). Always offered in
       "Play locally" rooms; in download rooms only while this viewer plays
       their own attached copy (see setOffsetControl).
       ---------------------------------------------------------------------- */

    {
      ;(function () {
        var offsetBtn = document.getElementById('syncOffsetBtn')
        var offsetPanel = document.getElementById('syncOffsetPanel')
        var offsetValue = document.getElementById('syncOffsetValue')
        var offsetReset = document.getElementById('syncOffsetReset')
        if (!offsetBtn || !offsetPanel) return

        function fmtOffset(o) {
          var str = o.toFixed(1).replace(/\.0$/, '')
          return (o > 0 ? '+' : '') + str + 's'
        }
        function nudge(delta) {
          syncOffset = Math.round((syncOffset + delta) * 10) / 10
          offsetValue.textContent = fmtOffset(syncOffset)
          withSyncGuard(function () {
            var dur = video.duration || 0
            var t = (video.currentTime || 0) + delta
            if (t < 0) t = 0
            if (dur && t > dur) t = dur
            video.currentTime = t
          })
        }

        function setVisible(on) {
          offsetBtn.style.display = on ? '' : 'none'
          if (!on) offsetPanel.hidden = true
        }
        if (window.ROOM_TYPE !== 'local') {
          setVisible(false)
          setOffsetControl = function (on) {
            if (!on) {
              syncOffset = 0
              offsetValue.textContent = fmtOffset(0)
            }
            setVisible(on)
          }
        }

        offsetBtn.addEventListener('click', function (e) {
          e.stopPropagation()
          // Shift+7 still reaches a hidden button.
          if (offsetBtn.style.display === 'none') return
          offsetPanel.hidden = !offsetPanel.hidden
        })
        offsetPanel.addEventListener('click', function (e) {
          e.stopPropagation()
          var step = e.target.closest('[data-step]')
          if (step) nudge(Number(step.getAttribute('data-step')))
        })
        offsetReset.addEventListener('click', function () {
          if (syncOffset !== 0) nudge(-syncOffset)
        })
        document.addEventListener('click', function () {
          offsetPanel.hidden = true
        })
      })()
    }

    /* ----------------------------------------------------------------------
       Autoplay gate — clicking it counts as a user gesture, after which we
       re-request a fresh sync so playback resumes exactly in step.
       ---------------------------------------------------------------------- */

    playGate.addEventListener('click', function () {
      hideGate()
      // Raise the sync guard so the play() below — which may run before the
      // room's position has been applied (video at 0) — doesn't echo a stale
      // control back and reset everyone. Re-join to pull the master state; the
      // incoming `sync` re-applies the correct position under the same guard.
      isSyncing = true
      var playPromise = video.play()
      if (playPromise && playPromise.catch) playPromise.catch(function () {})
      socket.emit('join_room', { roomSlug: slug, media: 1 })
      // Fallback release in case no fresh `sync` arrives promptly; applySync
      // re-raises and releases the guard when one does.
      setTimeout(function () { isSyncing = false }, 600)
    })
  }

  /* ------------------------------------------------------------------------
     External-room sync — same control protocol as video rooms, driven by a
     virtual playhead.
     --------------------------------------------------------------------
     We cannot reach into a cross-origin iframe to play / pause / seek its
     embedded player, so the room cannot share *the iframe's* timeline. What
     it CAN share is its own: a logical playhead that everyone agrees on,
     ticked locally and corrected from the same `sync` events upload rooms
     already use. The iframe is then driven from that playhead with the only
     two levers cross-origin embeds expose to us:

       • Play / seek → reload the iframe at `?t=N`, the de-facto standard
         query parameter most embed sites read on load.
       • Pause       → swap the iframe to `about:blank`, which truly stops
         it (no half-stuck audio).

     To keep us from thrashing the iframe on every micro-update, an applied
     `(isPlaying, currentTime)` pair is remembered and the iframe is only
     reloaded when one of them actually changes by something a viewer would
     notice (a different play state, or more than two seconds of drift).
     -------------------------------------------------------------------- */

  /** Forward declaration — assigned in the `if (isExternal)` block below. */
  var applyExternalSync = function () {}

  if (isExternal) {
    var iframe = document.getElementById('externalEmbed')
    var pausedOverlay = document.getElementById('externalPausedOverlay')

    /** Cleaned embed URL (no stale `t=`), used as the base for every reload. */
    var EXTERNAL_BASE = iframe.getAttribute('data-base') || iframe.src
    /** Unknown — we cannot read it from the iframe. Two hours covers a film. */
    var EXTERNAL_DURATION_FALLBACK = 7200

    /**
     * Virtual playhead. Mirrors the shape of an `<video>` (currentTime /
     * paused / duration) so the rest of the file can reason about it the
     * same way.
     */
    var vplay = {
      currentTime: 0,
      paused: true,
      duration: EXTERNAL_DURATION_FALLBACK,
      _tickHandle: null,
      _lastTickAt: 0,
    }

    /** Last `(isPlaying, currentTime)` we wrote to the iframe — see preamble. */
    var iframeApplied = { isPlaying: null, currentTime: 0 }
    /** Reload threshold, in seconds. Smaller drifts are absorbed silently. */
    var IFRAME_SEEK_TOLERANCE = 2

    /* --------------------------------------------------------------------
       Provider detection + SDK adapters
       ----------------------------------------------------------------
       YouTube and Vimeo expose official JS SDKs that let us drive their
       embedded players directly — no iframe reloads, no `?t=` prayers,
       no Resync needed. For those two hosts we attach an adapter built
       on the provider's SDK; for every other origin the existing generic
       reload-based flow further down keeps applying. The SDK script is
       lazy-loaded only when the current room actually uses that provider.
    ---------------------------------------------------------------------- */

    function detectProvider(rawUrl) {
      try {
        var u = new URL(rawUrl, window.location.href)
        var h = u.hostname.toLowerCase()
        if (
          h === 'youtu.be' ||
          h === 'youtube.com' ||
          h === 'www.youtube.com' ||
          h === 'm.youtube.com' ||
          h === 'music.youtube.com' ||
          h.endsWith('.youtube-nocookie.com')
        ) {
          return 'youtube'
        }
        if (h === 'vimeo.com' || h === 'www.vimeo.com' || h === 'player.vimeo.com') {
          return 'vimeo'
        }
      } catch (e) {
        /* malformed URL — treat as generic */
      }
      return 'generic'
    }

    function extractYouTubeId(rawUrl) {
      try {
        var u = new URL(rawUrl, window.location.href)
        if (u.hostname === 'youtu.be') {
          return u.pathname.slice(1).split('/')[0] || null
        }
        var em = /^\/(?:embed|v|shorts)\/([^/?]+)/.exec(u.pathname)
        if (em) return em[1]
        var v = u.searchParams.get('v')
        if (v) return v
      } catch (e) {
        /* malformed URL */
      }
      return null
    }

    function extractVimeoId(rawUrl) {
      try {
        var u = new URL(rawUrl, window.location.href)
        var m = /\/(?:video\/)?(\d+)/.exec(u.pathname)
        return m ? m[1] : null
      } catch (e) {
        /* malformed URL */
      }
      return null
    }

    /** Loads the YouTube IFrame Player API once; resolves when `window.YT` exists. */
    function loadYouTubeApi() {
      if (window.YT && window.YT.Player) return Promise.resolve()
      return new Promise(function (resolve) {
        var prev = window.onYouTubeIframeAPIReady
        window.onYouTubeIframeAPIReady = function () {
          if (typeof prev === 'function') {
            try {
              prev()
            } catch (e) {}
          }
          resolve()
        }
        if (!document.querySelector('script[data-yt-api]')) {
          var s = document.createElement('script')
          s.src = 'https://www.youtube.com/iframe_api'
          s.async = true
          s.setAttribute('data-yt-api', '1')
          document.head.appendChild(s)
        }
      })
    }

    /** Loads the Vimeo Player SDK once; resolves when `window.Vimeo.Player` exists. */
    function loadVimeoApi() {
      if (window.Vimeo && window.Vimeo.Player) return Promise.resolve()
      return new Promise(function (resolve, reject) {
        if (document.querySelector('script[data-vimeo-api]')) {
          var tries = 0
          ;(function check() {
            if (window.Vimeo && window.Vimeo.Player) return resolve()
            if (++tries > 50) return reject(new Error('vimeo-timeout'))
            setTimeout(check, 100)
          })()
          return
        }
        var s = document.createElement('script')
        s.src = 'https://player.vimeo.com/api/player.js'
        s.async = true
        s.setAttribute('data-vimeo-api', '1')
        s.onload = function () {
          resolve()
        }
        s.onerror = reject
        document.head.appendChild(s)
      })
    }

    /**
     * YouTube adapter — drives the YT iframe via the official IFrame Player
     * API. Reverse-syncs onStateChange events as `play`/`pause` control
     * messages so a viewer's click inside the YT player propagates to the
     * rest of the room.
     */
    function createYouTubeAdapter(iframeEl, hooks) {
      var player = null
      var ready = false
      /**
       * Suppresses state-change echoes for a short window after we
       * programmatically drive the player. Without this every applied
       * play/pause would re-broadcast itself, looping forever.
       */
      var driving = 0
      function endDrive() {
        driving = Math.max(0, driving - 1)
      }

      return {
        loadSource: function (rawUrl, initialTime, isPlaying) {
          var videoId = extractYouTubeId(rawUrl)
          if (!videoId) return Promise.reject(new Error('youtube-id'))

          ready = false
          var startAt = Math.max(0, Math.floor(initialTime || 0))
          iframeEl.src =
            'https://www.youtube.com/embed/' +
            encodeURIComponent(videoId) +
            '?enablejsapi=1' +
            '&origin=' +
            encodeURIComponent(window.location.origin) +
            '&autoplay=' +
            (isPlaying ? 1 : 0) +
            '&playsinline=1' +
            '&rel=0' +
            (startAt > 0 ? '&start=' + startAt : '')

          return loadYouTubeApi().then(function () {
            return new Promise(function (resolve) {
              player = new window.YT.Player(iframeEl.id, {
                events: {
                  onReady: function () {
                    ready = true
                    resolve()
                  },
                  onStateChange: function (e) {
                    if (driving > 0) return
                    var t = 0
                    try {
                      t = player.getCurrentTime()
                    } catch (err) {
                      /* player not yet ready */
                    }
                    if (e.data === 1 /* playing */) {
                      if (hooks.onUserPlay) hooks.onUserPlay(t)
                    } else if (e.data === 2 /* paused */) {
                      if (hooks.onUserPause) hooks.onUserPause(t)
                    }
                  },
                },
              })
            })
          })
        },

        apply: function (playing, currentTime, force) {
          if (!ready || !player) return
          driving++
          try {
            var cur = 0
            try {
              cur = player.getCurrentTime()
            } catch (e) {}
            if (force || Math.abs(cur - currentTime) > 1.5) {
              try {
                player.seekTo(currentTime, true)
              } catch (e) {}
            }
            var state = -1
            try {
              state = player.getPlayerState()
            } catch (e) {}
            if (playing && state !== 1) {
              try {
                player.playVideo()
              } catch (e) {}
            } else if (!playing && state !== 2) {
              try {
                player.pauseVideo()
              } catch (e) {}
            }
          } finally {
            setTimeout(endDrive, 1500)
          }
        },
      }
    }

    /**
     * Vimeo adapter — drives the Vimeo iframe through the official Player
     * SDK. The API is promise-based, so the "driving" suppressor uses the
     * promise lifecycle rather than a fixed timeout.
     */
    function createVimeoAdapter(iframeEl, hooks) {
      var player = null
      var ready = false
      var driving = 0
      function endDrive() {
        driving = Math.max(0, driving - 1)
      }

      return {
        loadSource: function (rawUrl, initialTime, isPlaying) {
          var videoId = extractVimeoId(rawUrl)
          if (!videoId) return Promise.reject(new Error('vimeo-id'))

          ready = false
          var startAt = Math.max(0, Math.floor(initialTime || 0))
          iframeEl.src =
            'https://player.vimeo.com/video/' +
            encodeURIComponent(videoId) +
            '?api=1' +
            '&autoplay=' +
            (isPlaying ? 1 : 0) +
            '&playsinline=1' +
            (startAt > 0 ? '#t=' + startAt + 's' : '')

          return loadVimeoApi().then(function () {
            return new Promise(function (resolve) {
              player = new window.Vimeo.Player(iframeEl)
              player.on('play', function () {
                if (driving > 0) return
                player
                  .getCurrentTime()
                  .then(function (t) {
                    if (hooks.onUserPlay) hooks.onUserPlay(t)
                  })
                  .catch(function () {})
              })
              player.on('pause', function () {
                if (driving > 0) return
                player
                  .getCurrentTime()
                  .then(function (t) {
                    if (hooks.onUserPause) hooks.onUserPause(t)
                  })
                  .catch(function () {})
              })
              player.on('seeked', function (data) {
                if (driving > 0) return
                var t = (data && data.seconds) || 0
                if (hooks.onUserSeek) hooks.onUserSeek(t)
              })
              player
                .ready()
                .then(function () {
                  ready = true
                  resolve()
                })
                .catch(function () {
                  resolve()
                })
            })
          })
        },

        apply: function (playing, currentTime, force) {
          if (!ready || !player) return
          driving++
          var chain = player
            .getCurrentTime()
            .then(function (cur) {
              if (force || Math.abs(cur - currentTime) > 1.5) {
                return player.setCurrentTime(currentTime)
              }
            })
            .then(function () {
              return playing ? player.play() : player.pause()
            })
            .catch(function () {})
          chain.then(function () {
            setTimeout(endDrive, 200)
          })
        },
      }
    }

    function createSdkAdapter(kind, iframeEl, hooks) {
      if (kind === 'youtube') return createYouTubeAdapter(iframeEl, hooks)
      if (kind === 'vimeo') return createVimeoAdapter(iframeEl, hooks)
      return null
    }

    /* ---- Per-room provider state -------------------------------------- */

    var providerKind = detectProvider(EXTERNAL_BASE)
    var sdkAdapter = null
    var sdkReady = false

    /**
     * Hooks an SDK adapter calls when it detects the visitor interacted
     * with the embedded player directly (e.g. clicked the YouTube play
     * button). Each event is broadcast as the same `control` message a
     * click on our own buttons would have produced — so the room stays
     * in sync regardless of which UI was used.
     */
    var sdkHooks = {
      onUserPlay: function (t) {
        if (isSyncing) return
        if (vplay.paused) {
          vplay.paused = false
          vplay.currentTime = t
          vplay._lastTickAt = Date.now()
          startTicking()
          updateExternalUI()
          emitControl('play', t)
        }
      },
      onUserPause: function (t) {
        if (isSyncing) return
        if (!vplay.paused) {
          vplay.paused = true
          vplay.currentTime = t
          stopTicking()
          updateExternalUI()
          emitControl('pause', t)
        }
      },
      onUserSeek: function (t) {
        if (isSyncing) return
        vplay.currentTime = t
        vplay._lastTickAt = Date.now()
        updateExternalUI()
        emitControl('seek', t)
      },
    }

    /**
     * (Re)initializes the SDK for the current `EXTERNAL_BASE`. Called both
     * at first load and from the `source_changed` socket event when the
     * embed URL changes. Falls back to generic reload control if the SDK
     * script fails or the URL is missing an id.
     */
    function setupProvider() {
      // We deliberately do not call `destroy()` on the old SDK player —
      // YouTube's destroy() removes the iframe element, and we want to
      // keep it. The old player is orphaned but harmless: once the iframe
      // src changes underneath it, it stops receiving postMessages.
      sdkAdapter = null
      sdkReady = false

      providerKind = detectProvider(EXTERNAL_BASE)

      if (providerKind !== 'youtube' && providerKind !== 'vimeo') {
        // Generic — let applyIframeState handle the about:blank / ?t= flow
        // for the (potentially new) URL.
        iframeApplied.currentTime = Number.NEGATIVE_INFINITY
        iframeApplied.isPlaying = null
        applyIframeState()
        return
      }

      var adapter = createSdkAdapter(providerKind, iframe, sdkHooks)
      if (!adapter) {
        providerKind = 'generic'
        return
      }

      sdkAdapter = adapter
      adapter
        .loadSource(EXTERNAL_BASE, vplay.currentTime, !vplay.paused)
        .then(function () {
          if (sdkAdapter !== adapter) return
          sdkReady = true
          pausedOverlay.classList.remove('is-visible')
          // The room state may have moved while the SDK was loading.
          adapter.apply(!vplay.paused, vplay.currentTime, true)
        })
        .catch(function () {
          // Fall back to generic reload-based control.
          if (sdkAdapter !== adapter) return
          sdkAdapter = null
          sdkReady = false
          providerKind = 'generic'
          iframeApplied.currentTime = Number.NEGATIVE_INFINITY
          iframeApplied.isPlaying = null
          applyIframeState()
        })
    }

    function urlWithTime(base, time) {
      var t = Math.max(0, Math.floor(time))
      try {
        var u = new URL(base, window.location.href)
        u.searchParams.set('t', String(t))
        return u.toString()
      } catch (err) {
        var sep = base.indexOf('?') >= 0 ? '&' : '?'
        return base + sep + 't=' + t
      }
    }

    /**
     * Reconciles the iframe with the virtual playhead. For SDK-backed
     * providers (YouTube / Vimeo) it delegates to the adapter, which uses
     * postMessage and never reloads. For generic embeds it falls back to
     * the reload model: about:blank when paused, `?t=N` when playing.
     *
     * @param {boolean=} force - when true, an SDK seek is applied even if
     *   the current player time is within tolerance. Used for explicit
     *   user seeks.
     */
    function applyIframeState(force) {
      if (sdkAdapter && sdkReady) {
        pausedOverlay.classList.remove('is-visible')
        sdkAdapter.apply(!vplay.paused, vplay.currentTime, !!force)
        return
      }

      if (vplay.paused) {
        if (iframeApplied.isPlaying !== false) {
          iframe.src = 'about:blank'
          iframeApplied.isPlaying = false
          iframeApplied.currentTime = vplay.currentTime
        }
        pausedOverlay.classList.add('is-visible')
        return
      }

      pausedOverlay.classList.remove('is-visible')

      var drift = Math.abs(iframeApplied.currentTime - vplay.currentTime)
      if (iframeApplied.isPlaying !== true || drift > IFRAME_SEEK_TOLERANCE) {
        iframe.src = urlWithTime(EXTERNAL_BASE, vplay.currentTime)
        iframeApplied.isPlaying = true
        iframeApplied.currentTime = vplay.currentTime
      }
    }

    function startTicking() {
      stopTicking()
      vplay._lastTickAt = Date.now()
      vplay._tickHandle = setInterval(function () {
        var now = Date.now()
        vplay.currentTime += (now - vplay._lastTickAt) / 1000
        vplay._lastTickAt = now
        // The iframeApplied.currentTime tracks ticking too, so a tiny drift
        // never triggers a reload — only an explicit seek does.
        iframeApplied.currentTime = vplay.currentTime
        updateExternalUI()
      }, 250)
    }

    function stopTicking() {
      if (vplay._tickHandle) {
        clearInterval(vplay._tickHandle)
        vplay._tickHandle = null
      }
    }

    /**
     * True while the visitor is actively dragging the seek bar. We skip the
     * poll loop's writes to `seek.value` and `curTime` while it is true so
     * the dragged thumb position isn't yanked back to the live playhead
     * mid-drag.
     */
    var draggingSeek = false

    function updateExternalUI() {
      if (document.activeElement !== seek && !draggingSeek) {
        seek.value = String(vplay.currentTime)
      }
      seek.max = String(vplay.duration)
      if (!draggingSeek) curTime.textContent = formatTime(vplay.currentTime)
      // Right-hand label stays as the "LIVE" badge from the template; we
      // don't overwrite it because we never learn the embed's real length.
      setIcon(playPause, vplay.paused ? 'play' : 'pause')
    }

    /**
     * Inbound `sync` handler — drop the virtual playhead onto the master
     * state. Extrapolates a playing room's currentTime by the network hop,
     * exactly like the video flow does.
     */
    applyExternalSync = function (state) {
      isSyncing = true

      var target = Number(state.currentTime) || 0
      if (state.isPlaying && state.serverTime) {
        target += (Date.now() - state.serverTime) / 1000
      }

      vplay.currentTime = Math.max(0, target)
      vplay._lastTickAt = Date.now()

      if (state.isPlaying && vplay.paused) {
        vplay.paused = false
        startTicking()
      } else if (!state.isPlaying && !vplay.paused) {
        vplay.paused = true
        stopTicking()
      }

      applyIframeState()
      updateExternalUI()

      setTimeout(function () {
        isSyncing = false
      }, 120)
    }

    /* ---- Local control actions — same socket protocol as video rooms --- */

    playPause.addEventListener('click', function () {
      if (isSyncing) return

      if (vplay.paused) {
        vplay.paused = false
        vplay._lastTickAt = Date.now()
        startTicking()
        applyIframeState()
        updateExternalUI()
        emitControl('play', vplay.currentTime)
      } else {
        vplay.paused = true
        stopTicking()
        applyIframeState()
        updateExternalUI()
        emitControl('pause', vplay.currentTime)
      }
    })

    function virtualSeek(t) {
      vplay.currentTime = Math.max(0, t)
      vplay._lastTickAt = Date.now()
      if (sdkAdapter && sdkReady) {
        // SDK: jump via the player API; no reload, no `?t=` URL gymnastics.
        applyIframeState(true)
      } else {
        // Generic: force the next reload even when drift is tiny so the
        // embed actually jumps.
        iframeApplied.currentTime = vplay.paused
          ? vplay.currentTime
          : Number.NEGATIVE_INFINITY
        applyIframeState()
      }
      updateExternalUI()
    }

    back10.addEventListener('click', function () {
      virtualSeek(vplay.currentTime - 10)
      emitControl('seek', vplay.currentTime)
    })

    fwd10.addEventListener('click', function () {
      virtualSeek(vplay.currentTime + 10)
      emitControl('seek', vplay.currentTime)
    })

    /**
     * Seek debouncing for external rooms — a drag must NOT fire one
     * `virtualSeek` per pixel. `input` only updates the visual scrub
     * position (cheap — just a label change); `change` fires once when the
     * thumb is released and is the only event that actually broadcasts the
     * seek and reloads the iframe. Without this, dragging the bar reloads
     * the embed dozens of times before the visitor lets go.
     */
    seek.addEventListener('input', function () {
      if (isSyncing) return
      draggingSeek = true
      curTime.textContent = formatTime(parseFloat(seek.value) || 0)
    })

    seek.addEventListener('change', function () {
      if (isSyncing) return
      draggingSeek = false
      virtualSeek(parseFloat(seek.value) || 0)
      emitControl('seek', vplay.currentTime)
    })

    // `change` does not fire if the slider is blurred without a value
    // commit — release the drag lock there too so the poll loop resumes.
    seek.addEventListener('blur', function () {
      draggingSeek = false
    })

    /**
     * "Resync everyone" — asks the server to broadcast a forced realignment
     * to every client in the room (including this one). Useful for the
     * inevitable drift between an iframe's actual frame and the shared room
     * clock during continuous playback. The button is only rendered for
     * external rooms.
     */
    var resyncBtn = document.getElementById('resyncBtn')
    if (resyncBtn) {
      resyncBtn.addEventListener('click', function () {
        // Visual feedback — flips off on the next applyIframeState().
        resyncBtn.classList.add('is-active')
        socket.emit('force_resync')
        setTimeout(function () {
          resyncBtn.classList.remove('is-active')
        }, 600)
      })
    }

    /**
     * Inbound `force_resync` — apply the room's master state exactly like a
     * normal sync, then force the iframe to reload at that time regardless
     * of how small the drift looks against our local model. The drift is in
     * the embed (which we cannot see), not in our virtual clock.
     */
    socket.on('force_resync', function (state) {
      iframeApplied.currentTime = Number.NEGATIVE_INFINITY
      iframeApplied.isPlaying = null
      applyExternalSync(state)
    })

    /* ----------------------------------------------------------------------
       Change-source modal — swap the embed for the next episode / another
       server. The new URL is broadcast through the socket; everyone reloads.
       ---------------------------------------------------------------------- */

    var sourceBtn = document.getElementById('sourceBtn')
    var sourceModal = document.getElementById('sourceModal')
    var newSourceUrl = document.getElementById('newSourceUrl')
    var confirmSource = document.getElementById('confirmSource')
    var cancelSource = document.getElementById('cancelSource')
    var sourceModalError = document.getElementById('sourceModalError')

    function openSourceModal() {
      newSourceUrl.value = EXTERNAL_BASE
      sourceModalError.hidden = true
      sourceModal.classList.add('is-open')
      sourceModal.setAttribute('aria-hidden', 'false')
      setTimeout(function () {
        newSourceUrl.focus()
        newSourceUrl.select()
      }, 30)
    }

    function closeSourceModal() {
      sourceModal.classList.remove('is-open')
      sourceModal.setAttribute('aria-hidden', 'true')
    }

    if (sourceBtn) {
      sourceBtn.addEventListener('click', openSourceModal)
      cancelSource.addEventListener('click', closeSourceModal)
      sourceModal.addEventListener('click', function (e) {
        if (e.target === sourceModal) closeSourceModal()
      })

      confirmSource.addEventListener('click', function () {
        var raw = String(newSourceUrl.value || '').trim()
        if (!raw) {
          sourceModalError.textContent = T('room.pasteEmbedFirst')
          sourceModalError.hidden = false
          return
        }
        try {
          var parsed = new URL(raw)
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('protocol')
          }
        } catch (err) {
          sourceModalError.textContent = T('app.serverInvalid')
          sourceModalError.hidden = false
          return
        }

        socket.emit('change_source', { url: raw })
        closeSourceModal()
      })
    }

    /**
     * Inbound `source_changed` — server has accepted a new embed URL. Rebuild
     * the base, reset the playhead, and reload the iframe from scratch. The
     * subtitle is cleared server-side too.
     */
    socket.on('source_changed', function (payload) {
      if (!payload || typeof payload.url !== 'string') return

      EXTERNAL_BASE = payload.url
      iframe.setAttribute('data-base', payload.url)

      vplay.currentTime = Number(payload.currentTime) || 0
      vplay._lastTickAt = Date.now()

      if (payload.isPlaying) {
        if (vplay.paused) {
          vplay.paused = false
          startTicking()
        }
      } else if (!vplay.paused) {
        vplay.paused = true
        stopTicking()
      }

      // Re-detect provider, swap the SDK adapter, and reload the iframe.
      setupProvider()
      updateExternalUI()

      // Source change wipes the subtitle.
      setSubtitleSource(null)
    })

    /**
     * The template loads the iframe with the raw embed URL so a slow first
     * sync still shows *something*. As soon as a sync arrives, the iframe is
     * brought in line with the room's master state. Provider setup lets
     * YouTube/Vimeo embeds attach their SDK immediately.
     */
    iframeApplied.isPlaying = true
    iframeApplied.currentTime = 0
    pausedOverlay.classList.remove('is-visible')
    updateExternalUI()
    setupProvider()
  }

  /* ------------------------------------------------------------------------
     Subtitles — available on EVERY room type. File/torrent rooms get a JS
     overlay rendered over the <video>; external rooms over the iframe (a
     cross-origin embed cannot host a <track> of ours). The cue text, the
     room-shared timing offset and the shared weight/size are all driven from
     here. A subtitle reaches the room either by searching OpenSubtitles
     (proxied by the server to dodge CORS) or by uploading an .srt/.vtt; both
     paths store the file on the room and broadcast `subtitle_changed`. The
     timing/weight/size are shared via `set_subtitle_settings`, so adjusting a
     slider updates the look for everyone — matching the mobile app. Both need
     the "subtitles" privilege; without it the settings apply on this device.

     "For me only": a viewer's own subtitle, shown on this device only and
     never stored (an OpenSubtitles result through /subtitle/personal, or a
     file read here). While it is on, the room's `subtitle_changed` is only
     remembered; "Use the general subtitle" or an episode switch goes back.
     ------------------------------------------------------------------------ */

  var subtitleText = document.getElementById('subtitleText')
  var subtitleBtn = document.getElementById('subtitleBtn')
  var subtitleSettingsBtn = document.getElementById('subtitleSettingsBtn')
  var subtitleModal = document.getElementById('subtitleModal')
  var subtitleSettingsModal = document.getElementById('subtitleSettingsModal')
  var subtitleModalError = document.getElementById('subtitleModalError')

  // Search controls
  var subtitleQuery = document.getElementById('subtitleQuery')
  var subtitleImdb = document.getElementById('subtitleImdb')
  var subtitleLang = document.getElementById('subtitleLang')
  var subtitleSeason = document.getElementById('subtitleSeason')
  var subtitleEpisode = document.getElementById('subtitleEpisode')
  var subtitleSearchBtn = document.getElementById('subtitleSearchBtn')
  var subtitleResults = document.getElementById('subtitleResults')

  // Upload control
  var subtitleFile = document.getElementById('subtitleFile')
  var confirmSubtitle = document.getElementById('confirmSubtitle')
  var cancelSubtitle = document.getElementById('cancelSubtitle')

  // For me only / for everyone, what is shown now, back to general, download
  var subtitleScopeEl = document.getElementById('subtitleScope')
  var subtitleCurrent = document.getElementById('subtitleCurrent')
  var subtitleUseGeneral = document.getElementById('subtitleUseGeneral')
  var subtitleDownload = document.getElementById('subtitleDownload')
  var subtitleSettingsScope = document.getElementById('subtitleSettingsScope')

  // Settings controls
  var subtitlePreviewText = document.getElementById('subtitlePreviewText')
  var subtitleTimingRange = document.getElementById('subtitleTimingRange')
  var subtitleTimingLabel = document.getElementById('subtitleTimingLabel')
  var subtitleTimingReset = document.getElementById('subtitleTimingReset')
  var subtitleWeightRange = document.getElementById('subtitleWeightRange')
  var subtitleWeightLabel = document.getElementById('subtitleWeightLabel')
  var subtitleSizeRange = document.getElementById('subtitleSizeRange')
  var subtitleSizeLabel = document.getElementById('subtitleSizeLabel')
  var closeSubtitleSettings = document.getElementById('closeSubtitleSettings')

  /** Parsed cue list, sorted by start time. */
  var subtitleCues = []
  /** Last rendered cue index — caches the linear-scan starting point. */
  var lastCueIndex = -1
  /** Display settings in use (the room's, seeded/updated by `subtitle_settings_changed`, or this viewer's own). */
  var subtitleOffset = 0
  var subtitleWeight = 500
  var subtitleSize = 28
  /** The room's last shared settings, kept while this viewer uses their own. */
  var roomSubSettings = { offset: 0, weight: 500, size: 28 }
  /** A viewer without the "subtitles" privilege changed the look on this device. */
  var subLocalTweaked = false
  /** The look in use before a personal subtitle (restored on the way back). */
  var generalLook = null

  /** The room's general subtitle file (remembered while a personal one is on). */
  var generalSubtitle = window.ROOM_SUBTITLE || null
  /** This viewer's own subtitle, `{ name }`, or null for the general one. */
  var personalSub = null
  /** The text and a name of the subtitle shown now ("Download subtitle"). */
  var shownSubText = ''
  var shownSubName = ''
  /** Bumped per load, so a late general fetch cannot replace a newer subtitle. */
  var subLoadSeq = 0
  /** Picked in the modal: 'me' / 'all'; null = the default (everyone when allowed). */
  var subScope = null

  /** Languages offered in the search picker — ISO 639-2/B, mirroring the app. */
  var SUBTITLE_LANGS = [
    { id: 'eng', label: 'English' },
    { id: 'ara', label: 'Arabic' },
    { id: 'spa', label: 'Spanish' },
    { id: 'fre', label: 'French' },
    { id: 'ger', label: 'German' },
    { id: 'ita', label: 'Italian' },
    { id: 'por', label: 'Portuguese' },
    { id: 'pob', label: 'Portuguese (BR)' },
    { id: 'rus', label: 'Russian' },
    { id: 'dut', label: 'Dutch' },
    { id: 'pol', label: 'Polish' },
    { id: 'swe', label: 'Swedish' },
    { id: 'tur', label: 'Turkish' },
    { id: 'hin', label: 'Hindi' },
    { id: 'heb', label: 'Hebrew' },
    { id: 'gre', label: 'Greek' },
    { id: 'rum', label: 'Romanian' },
    { id: 'cze', label: 'Czech' },
    { id: 'dan', label: 'Danish' },
    { id: 'fin', label: 'Finnish' },
    { id: 'nor', label: 'Norwegian' },
    { id: 'kor', label: 'Korean' },
    { id: 'jpn', label: 'Japanese' },
    { id: 'chi', label: 'Chinese' },
    { id: 'ind', label: 'Indonesian' },
    { id: 'vie', label: 'Vietnamese' },
    { id: 'tha', label: 'Thai' },
    { id: 'ukr', label: 'Ukrainian' },
    { id: 'fas', label: 'Persian' }
  ]

  /** OpenSubtitles id → BCP 47 tag, for language names in the page language. */
  var SUBTITLE_LANG_TAGS = {
    eng: 'en', ara: 'ar', spa: 'es', fre: 'fr', ger: 'de', ita: 'it', por: 'pt', pob: 'pt-BR',
    rus: 'ru', dut: 'nl', pol: 'pl', swe: 'sv', tur: 'tr', hin: 'hi', heb: 'he', gre: 'el',
    rum: 'ro', cze: 'cs', dan: 'da', fin: 'fi', nor: 'no', kor: 'ko', jpn: 'ja', chi: 'zh',
    ind: 'id', vie: 'vi', tha: 'th', ukr: 'uk', fas: 'fa',
  }

  function populateLanguages() {
    if (!subtitleLang || subtitleLang.options.length > 0) return
    var names = null
    try {
      names = new Intl.DisplayNames([window.LANG || 'en'], { type: 'language' })
    } catch (e) {}
    for (var i = 0; i < SUBTITLE_LANGS.length; i++) {
      var opt = document.createElement('option')
      opt.value = SUBTITLE_LANGS[i].id
      var tag = SUBTITLE_LANG_TAGS[SUBTITLE_LANGS[i].id]
      var label = SUBTITLE_LANGS[i].label
      try {
        if (names && tag) label = names.of(tag) || label
      } catch (e) {}
      opt.textContent = label
      subtitleLang.appendChild(opt)
    }
    // Same default as the app: Arabic for an Arabic UI, English otherwise.
    subtitleLang.value = window.LANG === 'ar' ? 'ara' : 'eng'
  }

  /* ---- Season / episode from the release name (like the app) ------------- */

  /** `S05E06`, `s5e6`, `S05.E06`, `S05xE06`; else a season-only `S04` / `Season 4`. */
  function parseSeasonEpisode(name) {
    name = String(name || '')
    var ep = /s(\d{1,2})[ ._-]?[ex](\d{1,2})/i.exec(name)
    if (ep) return { season: parseInt(ep[1], 10), episode: parseInt(ep[2], 10) }
    var s = /\bs(\d{1,2})\b/i.exec(name) || /season[ ._-]?(\d{1,2})/i.exec(name)
    if (s) return { season: parseInt(s[1], 10), episode: null }
    return { season: null, episode: null }
  }

  /** The magnet's `dn=` display name, if any. */
  function magnetDisplayName() {
    var magnet = (video && video.getAttribute('data-magnet')) || ''
    var m = /[?&]dn=([^&]+)/i.exec(magnet)
    if (!m) return ''
    try {
      return decodeURIComponent(m[1].replace(/\+/g, ' ')).trim()
    } catch (e) {
      return m[1]
    }
  }

  /** Richest name first: the file name, then the magnet's name, then the room name. */
  function releaseName() {
    var file = String(window.ROOM_RELEASE || '').trim()
    // Uploaded files are stored under generated names; only use a file name
    // that actually carries an episode/season tag.
    if (file && parseSeasonEpisode(file).season) return file
    return magnetDisplayName() || window.ROOM_NAME || ''
  }

  var seSeeded = false
  function seedSeasonEpisode() {
    if (seSeeded) return
    seSeeded = true
    var se = parseSeasonEpisode(releaseName())
    if (subtitleSeason && se.season && !subtitleSeason.value) subtitleSeason.value = String(se.season)
    if (subtitleEpisode && se.episode && !subtitleEpisode.value) subtitleEpisode.value = String(se.episode)
  }

  /** Current playhead time in seconds, whichever player this room uses. */
  function subtitlePlayheadTime() {
    if (isExternal) return vplay ? vplay.currentTime : 0
    return video ? video.currentTime : 0
  }

  /* This device's own display choices (localStorage, never shared): hide the
     subtitles, and the background behind the text — none (shadow only), dim
     (see-through black, the default) or solid black. */
  var SUB_BGS = ['none', 'dim', 'solid']
  var subtitleOverlay = document.getElementById('subtitleOverlay')
  var subtitleVisibleSwitch = document.getElementById('subtitleVisibleSwitch')
  var subtitleBgChoice = document.getElementById('subtitleBgChoice')
  var subtitlesHidden = localStorage.getItem('tc_sub_hidden') === '1'
  var subtitleBg = SUB_BGS.indexOf(localStorage.getItem('tc_sub_bg')) >= 0 ? localStorage.getItem('tc_sub_bg') : 'dim'

  /** Pushes the shared weight/size and this device's background onto the overlay (and the settings preview). */
  function applySubtitleStyle() {
    ;[subtitleText, subtitlePreviewText].forEach(function (el) {
      if (!el) return
      el.style.fontSize = subtitleSize + 'px'
      el.style.fontWeight = String(subtitleWeight)
      SUB_BGS.forEach(function (bg) {
        el.classList.toggle('subtitle-text--bg-' + bg, bg === subtitleBg)
      })
    })
    if (subtitleOverlay) subtitleOverlay.hidden = subtitlesHidden
    if (subtitleVisibleSwitch) subtitleVisibleSwitch.setAttribute('aria-checked', subtitlesHidden ? 'false' : 'true')
    if (subtitleBgChoice) {
      subtitleBgChoice.querySelectorAll('[data-sub-bg]').forEach(function (chip) {
        var on = chip.getAttribute('data-sub-bg') === subtitleBg
        chip.classList.toggle('is-active', on)
        chip.setAttribute('aria-pressed', on ? 'true' : 'false')
      })
    }
  }

  /** Shows or hides the subtitles on this device (the H key and the settings switch). */
  function setSubtitlesHidden(hidden) {
    subtitlesHidden = !!hidden
    localStorage.setItem('tc_sub_hidden', subtitlesHidden ? '1' : '0')
    applySubtitleStyle()
  }
  Room.toggleSubtitles = function () {
    setSubtitlesHidden(!subtitlesHidden)
    if (window.showToast) showToast(T(subtitlesHidden ? 'room.subHidden' : 'room.subShown'))
  }

  if (subtitleVisibleSwitch)
    subtitleVisibleSwitch.addEventListener('click', function () {
      setSubtitlesHidden(!subtitlesHidden)
    })
  if (subtitleBgChoice)
    subtitleBgChoice.addEventListener('click', function (e) {
      var chip = e.target.closest('[data-sub-bg]')
      if (!chip) return
      subtitleBg = chip.getAttribute('data-sub-bg')
      localStorage.setItem('tc_sub_bg', subtitleBg)
      applySubtitleStyle()
    })

  /**
   * Parses an SRT or WebVTT string into a sorted `{start, end, text}` cue list.
   * Tolerant of either separator (`,` for SRT, `.` for VTT) and of stray cue
   * numbers / VTT headers between cues.
   */
  function parseSubtitles(text) {
    text = String(text || '').replace(/\r\n?/g, '\n').replace(/^﻿/, '')

    var lines = text.split('\n')
    var tsRe =
      /^\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/

    function toSeconds(h, m, s, frac) {
      return (
        (parseInt(h, 10) || 0) * 3600 +
        parseInt(m, 10) * 60 +
        parseInt(s, 10) +
        parseFloat('0.' + (frac || '0'))
      )
    }

    var cues = []
    var i = 0
    while (i < lines.length) {
      var m = tsRe.exec(lines[i])
      if (m) {
        var start = toSeconds(m[1], m[2], m[3], m[4])
        var end = toSeconds(m[5], m[6], m[7], m[8])
        i++
        var body = []
        while (i < lines.length && lines[i].trim() !== '') {
          // Drop simple HTML/VTT styling tags so plain text renders.
          body.push(lines[i].replace(/<[^>]+>/g, ''))
          i++
        }
        if (body.length > 0 && end > start) {
          cues.push({ start: start, end: end, text: body.join('\n') })
        }
      } else {
        i++
      }
    }

    cues.sort(function (a, b) {
      return a.start - b.start
    })
    return cues
  }

  /**
   * Loads a subtitle file by name (the bare filename stored on the room).
   * Pass `null` to clear the overlay entirely.
   */
  function setSubtitleSource(filename) {
    var seq = ++subLoadSeq
    if (!filename) {
      subtitleCues = []
      lastCueIndex = -1
      shownSubText = ''
      if (subtitleText) subtitleText.textContent = ''
      renderSubtitleScope()
      return
    }

    var url = '/subtitles/' + encodeURIComponent(filename) + '?t=' + Date.now()
    fetch(url, { credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('http')
        return res.text()
      })
      .then(function (text) {
        if (seq !== subLoadSeq) return
        subtitleCues = parseSubtitles(text)
        lastCueIndex = -1
        shownSubText = text
        shownSubName = window.ROOM_NAME || ''
        renderSubtitleScope()
      })
      .catch(function () {
        if (seq !== subLoadSeq) return
        subtitleCues = []
        lastCueIndex = -1
        shownSubText = ''
        if (subtitleText) subtitleText.textContent = ''
        renderSubtitleScope()
      })
  }

  /** Shows this viewer's own subtitle (on this device only). False when the text has no cues. */
  function setPersonalSubtitle(text, name) {
    var cues = parseSubtitles(text)
    if (cues.length === 0) return false
    subLoadSeq++
    if (!personalSub) generalLook = { offset: subtitleOffset, weight: subtitleWeight, size: subtitleSize }
    personalSub = { name: String(name || '') }
    // The room's timing belongs to the room's file: start this one in sync.
    subtitleOffset = 0
    subtitleCues = cues
    lastCueIndex = -1
    shownSubText = text
    shownSubName = personalSub.name
    syncSettingsControls()
    renderSubtitleScope()
    return true
  }

  /** A subtitle file's text: UTF-8, else Windows-1256 (common for Arabic), like the server. */
  function decodeSubtitle(buffer) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    } catch (e) {
      return new TextDecoder('windows-1256').decode(buffer)
    }
  }

  /** Back to the room's general subtitle (and the look that goes with it). */
  function useGeneralSubtitle() {
    if (!personalSub) return
    personalSub = null
    var look = subLocalTweaked && generalLook ? generalLook : roomSubSettings
    subtitleOffset = look.offset
    subtitleWeight = look.weight
    subtitleSize = look.size
    generalLook = null
    syncSettingsControls()
    setSubtitleSource(generalSubtitle)
  }

  /** Saves the subtitle shown now (personal or general) as an .srt / .vtt file. */
  function downloadShownSubtitle() {
    if (!shownSubText) return
    var vtt = /^\uFEFF?\s*WEBVTT/.test(shownSubText)
    var base = String(shownSubName || window.ROOM_NAME || 'subtitle')
      .replace(/\.(srt|vtt)$/i, '')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .trim() || 'subtitle'
    var blob = new Blob([shownSubText], { type: vtt ? 'text/vtt' : 'application/x-subrip' })
    var a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = base + (vtt ? '.vtt' : '.srt')
    document.body.appendChild(a)
    a.click()
    setTimeout(function () {
      URL.revokeObjectURL(a.href)
      a.remove()
    }, 1000)
  }

  /** 'me' or 'all': where a subtitle picked in the modal goes. */
  function subtitleTarget() {
    if (!canDo('subtitles')) return 'me'
    return subScope || 'all'
  }

  /** The modal's "For me only / For everyone" choice and what is shown now. */
  function renderSubtitleScope() {
    var target = subtitleTarget()
    if (subtitleScopeEl) {
      subtitleScopeEl.querySelectorAll('[data-sub-scope]').forEach(function (chip) {
        var scope = chip.getAttribute('data-sub-scope')
        if (scope === 'all') chip.hidden = !canDo('subtitles')
        chip.classList.toggle('is-active', scope === target)
        chip.setAttribute('aria-pressed', scope === target ? 'true' : 'false')
      })
    }
    if (confirmSubtitle && !confirmSubtitle.disabled) {
      confirmSubtitle.textContent = T(target === 'me' ? 'room.subUseFile' : 'room.uploadFile')
    }
    if (subtitleResults) {
      subtitleResults.querySelectorAll('.sub-result-add:not(:disabled)').forEach(function (b) {
        b.textContent = T(target === 'me' ? 'room.subUse' : 'room.add')
      })
    }
    if (subtitleCurrent) {
      subtitleCurrent.textContent = personalSub
        ? T('room.subShowingMine', { name: personalSub.name })
        : generalSubtitle
          ? T('room.subShowingGeneral')
          : T('room.subNone')
      subtitleCurrent.title = subtitleCurrent.textContent
    }
    if (subtitleUseGeneral) subtitleUseGeneral.hidden = !personalSub
    if (subtitleDownload) subtitleDownload.hidden = !shownSubText
    if (subtitleSettingsScope) {
      subtitleSettingsScope.textContent = T(subtitleSettingsShared() ? 'room.appliesToAll' : 'room.appliesToMe')
    }
  }

  /** Whether the timing/weight/size are the room's (broadcast) or this viewer's own. */
  function subtitleSettingsShared() {
    return !personalSub && canDo('subtitles')
  }

  /** The text of a web route's error answer (`{ error }`), or the "not allowed" one on 403. */
  function subtitleErrorText(status, body, fallback) {
    if (status === 403) return T('app.noPermission')
    return (body && body.error) || fallback
  }

  /**
   * Picks the cue at the given time. Linear scan with a "remember the last hit"
   * optimization — subtitle files almost always step forward, so we usually
   * find the next cue within one or two iterations.
   */
  function findCue(time) {
    if (subtitleCues.length === 0) return null

    var n = subtitleCues.length
    // Try a small window around the last hit before falling back to scan.
    if (lastCueIndex >= 0 && lastCueIndex < n) {
      var c = subtitleCues[lastCueIndex]
      if (time >= c.start && time < c.end) return c
    }

    for (var i = 0; i < n; i++) {
      var cue = subtitleCues[i]
      if (time < cue.start) return null
      if (time < cue.end) {
        lastCueIndex = i
        return cue
      }
    }
    return null
  }

  function renderSubtitle() {
    if (!subtitleText) return
    if (subtitleCues.length === 0) {
      if (subtitleText.textContent !== '') subtitleText.textContent = ''
      return
    }
    var cue = findCue(subtitlePlayheadTime() + subtitleOffset)
    var next = cue ? cue.text : ''
    if (subtitleText.textContent !== next) subtitleText.textContent = next
  }

  // A dedicated render loop — the playback tick only runs while playing, but
  // subtitles need to refresh on offset/seek changes even while paused.
  setInterval(renderSubtitle, 150)

  /* ---- Shared settings: labels, sync, broadcast --------------------------- */

  function timingLabel(offset) {
    if (Math.abs(offset) < 0.05) return T('app.subtitleInSync')
    var secs = Math.abs(offset).toFixed(1)
    var dir = offset > 0 ? T('app.subtitleLater') : T('app.subtitleEarlier')
    var sign = offset > 0 ? '+' : '−'
    return sign + secs + ' s · ' + dir
  }

  /** Reflects the shared settings into the sliders/labels/overlay (no broadcast). */
  function syncSettingsControls() {
    if (subtitleTimingRange) subtitleTimingRange.value = String(subtitleOffset)
    if (subtitleTimingLabel) subtitleTimingLabel.textContent = timingLabel(subtitleOffset)
    if (subtitleTimingReset) subtitleTimingReset.disabled = subtitleOffset === 0
    if (subtitleWeightRange) subtitleWeightRange.value = String(subtitleWeight)
    if (subtitleWeightLabel) subtitleWeightLabel.textContent = String(subtitleWeight)
    if (subtitleSizeRange) subtitleSizeRange.value = String(subtitleSize)
    if (subtitleSizeLabel) subtitleSizeLabel.textContent = String(subtitleSize)
    applySubtitleStyle()
  }

  /**
   * Inbound shared settings — seeds a newcomer on join + live updates. Kept
   * aside (not shown) while this viewer uses their own subtitle or look.
   */
  function applyRemoteSubtitleSettings(payload) {
    if (!payload) return
    if (isFinite(Number(payload.offset))) roomSubSettings.offset = Number(payload.offset)
    if (isFinite(Number(payload.weight))) roomSubSettings.weight = Number(payload.weight)
    if (isFinite(Number(payload.size))) roomSubSettings.size = Number(payload.size)
    if (personalSub || subLocalTweaked) return
    subtitleOffset = roomSubSettings.offset
    subtitleWeight = roomSubSettings.weight
    subtitleSize = roomSubSettings.size
    lastCueIndex = -1
    syncSettingsControls()
  }

  /**
   * Broadcasts the current shared settings to the room (clamped server-side).
   * Without the "subtitles" privilege, or with a personal subtitle on, they
   * stay on this device.
   */
  function commitSubtitleSettings() {
    if (!subtitleSettingsShared()) {
      if (!personalSub) subLocalTweaked = true
      return
    }
    socket.emit('set_subtitle_settings', {
      offset: subtitleOffset,
      weight: subtitleWeight,
      size: subtitleSize
    })
  }

  /* ---- Modal helpers ------------------------------------------------------ */

  function openModalEl(el) {
    if (!el) return
    el.classList.add('is-open')
    el.setAttribute('aria-hidden', 'false')
  }
  function closeModalEl(el) {
    if (!el) return
    el.classList.remove('is-open')
    el.setAttribute('aria-hidden', 'true')
  }

  function openSubtitleModal() {
    if (subtitleModalError) subtitleModalError.hidden = true
    if (subtitleFile) subtitleFile.value = ''
    if (subtitleQuery && !subtitleQuery.value) subtitleQuery.value = window.ROOM_NAME || ''
    var firstOpen = !seSeeded
    seedSeasonEpisode()
    renderSubtitleScope()
    openModalEl(subtitleModal)
    // Like the app: with an IMDb id, the first open searches straight away.
    if (firstOpen && subtitleImdb && subtitleImdb.value.trim()) runSearch()
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }

  /* ---- Search OpenSubtitles ----------------------------------------------- */

  function renderResults(results) {
    if (!subtitleResults) return
    subtitleResults.innerHTML = ''
    if (!results || results.length === 0) {
      subtitleResults.innerHTML =
        '<p class="sub-results-empty">' + escapeHtml(T('app.subtitlesNoResults')) + '</p>'
      return
    }
    var max = Math.min(results.length, 30)
    var addLabel = T(subtitleTarget() === 'me' ? 'room.subUse' : 'room.add')
    for (var i = 0; i < max; i++) {
      var r = results[i]
      var row = document.createElement('div')
      row.className = 'sub-result'
      var metaParts = []
      if (r.downloadsCount) metaParts.push(escapeHtml(r.downloadsCount) + ' ' + icon('download'))
      if (r.rating) metaParts.push(icon('star', 'icon--fill') + ' ' + escapeHtml(r.rating))
      if (r.format) metaParts.push(escapeHtml(String(r.format).toUpperCase()))
      var meta = metaParts.join(' · ')
      row.innerHTML =
        '<span class="sub-result-lang">' + escapeHtml((r.langId || '').toUpperCase()) + '</span>' +
        '<span class="sub-result-main">' +
        '<span class="sub-result-title">' + escapeHtml(r.releaseName || r.fileName || T('room.subtitle')) + '</span>' +
        '<span class="sub-result-meta">' + meta + '</span>' +
        '</span>' +
        '<button class="btn-primary sub-result-add" type="button">' + escapeHtml(addLabel) + '</button>'
      ;(function (result, button) {
        button.addEventListener('click', function () {
          attachSubtitle(result, button)
        })
      })(r, row.querySelector('.sub-result-add'))
      subtitleResults.appendChild(row)
    }
  }

  function runSearch() {
    if (!subtitleResults) return
    var query = ((subtitleQuery && subtitleQuery.value) || '').trim()
    // IMDb id first (accepts tt1190634, bare digits or an IMDb URL), like the app.
    var imdbRaw = ((subtitleImdb && subtitleImdb.value) || '').trim()
    var imdbDigits = (/(?:tt)?(\d{5,10})/i.exec(imdbRaw) || [])[1] || ''
    if (!query && !imdbDigits) {
      subtitleResults.innerHTML = '<p class="sub-results-empty">' + escapeHtml(T('room.typeToSearch')) + '</p>'
      return
    }
    var params = new URLSearchParams()
    if (imdbDigits) params.set('imdbId', 'tt' + imdbDigits)
    else params.set('query', query)
    params.set('lang', (subtitleLang && subtitleLang.value) || 'eng')
    var s = parseInt(subtitleSeason && subtitleSeason.value, 10)
    var e = parseInt(subtitleEpisode && subtitleEpisode.value, 10)
    if (isFinite(s) && s > 0) params.set('season', String(s))
    if (isFinite(e) && e > 0) params.set('episode', String(e))

    subtitleResults.innerHTML = '<p class="sub-results-empty">' + escapeHtml(T('app.subtitlesSearching')) + '</p>'
    if (subtitleSearchBtn) subtitleSearchBtn.disabled = true

    fetch('/room/' + encodeURIComponent(slug) + '/subtitles/search?' + params.toString(), {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    })
      .then(function (res) {
        return res.json().then(function (b) {
          return { ok: res.ok, body: b }
        })
      })
      .then(function (r) {
        if (subtitleSearchBtn) subtitleSearchBtn.disabled = false
        if (!r.ok) {
          subtitleResults.innerHTML =
            '<p class="sub-results-empty">' +
            escapeHtml((r.body && r.body.error) || T('room.searchFailed')) +
            '</p>'
          return
        }
        renderResults(r.body && r.body.results)
      })
      .catch(function () {
        if (subtitleSearchBtn) subtitleSearchBtn.disabled = false
        subtitleResults.innerHTML =
          '<p class="sub-results-empty">' + escapeHtml(T('room.networkError')) + '</p>'
      })
  }

  function attachSubtitle(result, button) {
    if (!result || !result.downloadLink) return
    if (subtitleTarget() === 'me') return usePersonalResult(result, button)
    if (button) {
      button.disabled = true
      button.textContent = T('room.adding')
    }
    fetch('/room/' + encodeURIComponent(slug) + '/subtitle/opensubtitles', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ downloadLink: result.downloadLink, format: result.format || 'srt' })
    })
      .then(function (res) {
        return res.json().then(function (b) {
          return { ok: res.ok, status: res.status, body: b }
        })
      })
      .then(function (r) {
        if (button) {
          button.disabled = false
          button.textContent = T('room.add')
        }
        if (r.ok && r.body && r.body.filename) {
          // Server broadcasts `subtitle_changed`; our handler loads it.
          // The room's new subtitle replaces a personal one here too.
          useGeneralSubtitle()
          closeModalEl(subtitleModal)
          if (window.showToast) showToast(T('app.subtitleAdded'), 'success')
        } else if (window.showToast) {
          showToast(subtitleErrorText(r.status, r.body, T('app.subtitleApplyFailed')), 'error')
        }
      })
      .catch(function () {
        if (button) {
          button.disabled = false
          button.textContent = T('room.add')
        }
        if (window.showToast) showToast(T('room.networkError'), 'error')
      })
  }

  /** "For me only": the result's text comes back to this viewer; nothing is stored. */
  function usePersonalResult(result, button) {
    if (button) {
      button.disabled = true
      button.textContent = T('room.adding')
    }
    var done = function () {
      if (button) {
        button.disabled = false
        button.textContent = T(subtitleTarget() === 'me' ? 'room.subUse' : 'room.add')
      }
    }
    var csrf = document.querySelector('input[name="_csrf"]')
    fetch('/room/' + encodeURIComponent(slug) + '/subtitle/personal', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/plain, application/json',
        'X-CSRF-TOKEN': csrf ? csrf.value : '',
      },
      body: JSON.stringify({ downloadLink: result.downloadLink })
    })
      .then(function (res) {
        // Success is the subtitle's text; a failure is JSON `{ error }`.
        if (res.ok) return res.text().then(function (text) { return { ok: true, text: text } })
        return res
          .json()
          .catch(function () { return {} })
          .then(function (b) { return { ok: false, status: res.status, body: b } })
      })
      .then(function (r) {
        done()
        if (r.ok && setPersonalSubtitle(r.text, result.releaseName || result.fileName || T('room.subtitle'))) {
          closeModalEl(subtitleModal)
          if (window.showToast) showToast(T('room.subPersonalOn'), 'success')
        } else if (window.showToast) {
          showToast(r.ok ? T('room.subUnreadable') : subtitleErrorText(r.status, r.body, T('app.subtitleApplyFailed')), 'error')
        }
      })
      .catch(function () {
        done()
        if (window.showToast) showToast(T('room.networkError'), 'error')
      })
  }

  /* ---- Upload a file ------------------------------------------------------ */

  function uploadSubtitleFile() {
    var file = subtitleFile && subtitleFile.files && subtitleFile.files[0]
    if (!file) {
      if (subtitleModalError) {
        subtitleModalError.textContent = T('room.chooseSubFile')
        subtitleModalError.hidden = false
      }
      return
    }

    // "For me only": read here, never uploaded.
    if (subtitleTarget() === 'me') {
      if (!/\.(srt|vtt)$/i.test(file.name || '')) {
        subtitleModalError.textContent = T('room.subUnreadable')
        subtitleModalError.hidden = false
        return
      }
      var reader = new FileReader()
      reader.onload = function () {
        if (setPersonalSubtitle(decodeSubtitle(reader.result), file.name)) {
          closeModalEl(subtitleModal)
          if (window.showToast) showToast(T('room.subPersonalOn'), 'success')
        } else {
          subtitleModalError.textContent = T('room.subUnreadable')
          subtitleModalError.hidden = false
        }
      }
      reader.onerror = function () {
        subtitleModalError.textContent = T('room.subUnreadable')
        subtitleModalError.hidden = false
      }
      reader.readAsArrayBuffer(file)
      return
    }

    var form = new FormData()
    form.append('subtitle', file)

    var xhr = new XMLHttpRequest()
    xhr.open('POST', '/room/' + encodeURIComponent(slug) + '/subtitle')
    xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest')
    xhr.setRequestHeader('Accept', 'application/json')
    confirmSubtitle.disabled = true
    confirmSubtitle.textContent = T('app.uploadingVideo')

    xhr.addEventListener('load', function () {
      confirmSubtitle.disabled = false
      confirmSubtitle.textContent = T(subtitleTarget() === 'me' ? 'room.subUseFile' : 'room.uploadFile')
      var body = {}
      try {
        body = JSON.parse(xhr.responseText)
      } catch (e) {}

      if (xhr.status >= 200 && xhr.status < 300 && body.filename) {
        // The server already broadcast `subtitle_changed` — our handler loads it.
        // The room's new subtitle replaces a personal one here too.
        useGeneralSubtitle()
        closeModalEl(subtitleModal)
        if (window.showToast) showToast(T('app.subtitleAdded'), 'success')
      } else {
        subtitleModalError.textContent = subtitleErrorText(xhr.status, body, T('room.uploadFailed', { status: xhr.status }))
        subtitleModalError.hidden = false
      }
    })
    xhr.addEventListener('error', function () {
      confirmSubtitle.disabled = false
      confirmSubtitle.textContent = T(subtitleTarget() === 'me' ? 'room.subUseFile' : 'room.uploadFile')
      subtitleModalError.textContent = T('room.networkError')
      subtitleModalError.hidden = false
    })
    xhr.send(form)
  }

  /* ---- Wiring ------------------------------------------------------------- */

  if (subtitleBtn) subtitleBtn.addEventListener('click', openSubtitleModal)
  if (cancelSubtitle)
    cancelSubtitle.addEventListener('click', function () {
      closeModalEl(subtitleModal)
    })
  if (subtitleModal)
    subtitleModal.addEventListener('click', function (e) {
      if (e.target === subtitleModal) closeModalEl(subtitleModal)
    })
  if (subtitleSearchBtn) subtitleSearchBtn.addEventListener('click', runSearch)
  ;[subtitleImdb, subtitleQuery, subtitleSeason, subtitleEpisode].forEach(function (input) {
    if (!input) return
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault()
        runSearch()
      }
    })
  })
  // Changing the language re-runs the search, like the app.
  if (subtitleLang)
    subtitleLang.addEventListener('change', function () {
      if ((subtitleImdb && subtitleImdb.value.trim()) || (subtitleQuery && subtitleQuery.value.trim())) runSearch()
    })
  if (confirmSubtitle) confirmSubtitle.addEventListener('click', uploadSubtitleFile)
  if (subtitleScopeEl)
    subtitleScopeEl.addEventListener('click', function (e) {
      var chip = e.target.closest('[data-sub-scope]')
      if (!chip) return
      subScope = chip.getAttribute('data-sub-scope')
      renderSubtitleScope()
    })
  if (subtitleUseGeneral)
    subtitleUseGeneral.addEventListener('click', function () {
      useGeneralSubtitle()
      renderSubtitleScope()
    })
  if (subtitleDownload) subtitleDownload.addEventListener('click', downloadShownSubtitle)

  if (subtitleSettingsBtn)
    subtitleSettingsBtn.addEventListener('click', function () {
      syncSettingsControls()
      renderSubtitleScope()
      openModalEl(subtitleSettingsModal)
    })
  if (closeSubtitleSettings)
    closeSubtitleSettings.addEventListener('click', function () {
      closeModalEl(subtitleSettingsModal)
    })
  if (subtitleSettingsModal)
    subtitleSettingsModal.addEventListener('click', function (e) {
      if (e.target === subtitleSettingsModal) closeModalEl(subtitleSettingsModal)
    })

  // Timing/weight/size: preview live while dragging, broadcast on release.
  if (subtitleTimingRange) {
    subtitleTimingRange.addEventListener('input', function () {
      subtitleOffset = Math.round(parseFloat(subtitleTimingRange.value) * 10) / 10
      if (subtitleTimingLabel) subtitleTimingLabel.textContent = timingLabel(subtitleOffset)
      if (subtitleTimingReset) subtitleTimingReset.disabled = subtitleOffset === 0
      lastCueIndex = -1
    })
    subtitleTimingRange.addEventListener('change', commitSubtitleSettings)
  }
  if (subtitleTimingReset)
    subtitleTimingReset.addEventListener('click', function () {
      subtitleOffset = 0
      syncSettingsControls()
      commitSubtitleSettings()
    })
  if (subtitleWeightRange) {
    subtitleWeightRange.addEventListener('input', function () {
      subtitleWeight = parseInt(subtitleWeightRange.value, 10) || 500
      if (subtitleWeightLabel) subtitleWeightLabel.textContent = String(subtitleWeight)
      applySubtitleStyle()
    })
    subtitleWeightRange.addEventListener('change', commitSubtitleSettings)
  }
  if (subtitleSizeRange) {
    subtitleSizeRange.addEventListener('input', function () {
      subtitleSize = parseInt(subtitleSizeRange.value, 10) || 28
      if (subtitleSizeLabel) subtitleSizeLabel.textContent = String(subtitleSize)
      applySubtitleStyle()
    })
    subtitleSizeRange.addEventListener('change', commitSubtitleSettings)
  }

  /** Broadcast: a new subtitle was uploaded/attached. Each client refetches it. */
  socket.on('subtitle_changed', function (payload) {
    var filename = payload && typeof payload.filename === 'string' ? payload.filename : null
    generalSubtitle = filename
    // A viewer on their own subtitle keeps it; this one waits for "Use the general subtitle".
    if (personalSub) return renderSubtitleScope()
    setSubtitleSource(filename)
  })

  /** Shared display settings — seeded on join, updated live by any viewer. */
  socket.on('subtitle_settings_changed', applyRemoteSubtitleSettings)

  populateLanguages()
  applySubtitleStyle()
  if (window.ROOM_SUBTITLE) setSubtitleSource(window.ROOM_SUBTITLE)
  /** An episode switch drops this viewer's own subtitle: back to the room's. */
  Room.dropPersonalSubtitle = function (filename) {
    if (typeof filename === 'string' || filename === null) generalSubtitle = filename || null
    useGeneralSubtitle()
    renderSubtitleScope()
  }

  /* ------------------------------------------------------------------------
     Delete-room modal — a confirmation gate in front of the delete form.
     The form itself posts to /room/:slug/delete; the server enforces the
     password and "nobody else watching" rules.
     ------------------------------------------------------------------------ */

  function openModal() {
    deleteModal.classList.add('is-open')
    deleteModal.setAttribute('aria-hidden', 'false')
  }

  function closeModal() {
    deleteModal.classList.remove('is-open')
    deleteModal.setAttribute('aria-hidden', 'true')
  }

  if (deleteBtn && deleteModal && cancelDelete) {
    deleteBtn.addEventListener('click', openModal)
    cancelDelete.addEventListener('click', closeModal)

    // A click on the dimmed backdrop (outside the card) closes the modal.
    deleteModal.addEventListener('click', function (e) {
      if (e.target === deleteModal) closeModal()
    })

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeModal()
    })
  }

  /* ------------------------------------------------------------------------
     Share link — copy the room URL to the clipboard
     ------------------------------------------------------------------------ */

  /** Opens a top-layer sheet; its [data-close] buttons and the backdrop close it. */
  function openSheet(dlg) {
    if (!dlg) return
    if (!dlg._wired) {
      dlg._wired = true
      dlg.addEventListener('click', function (e) {
        if (e.target === dlg || e.target.closest('[data-close]')) dlg.close()
      })
    }
    if (!dlg.open) dlg.showModal()
  }

  /* ---- Share: QR code + copy link / native share ------------------------- */

  var shareBtn = document.getElementById('shareBtn')
  var shareSheet = document.getElementById('shareSheet')
  var roomUrl = location.origin + '/room/' + encodeURIComponent(slug)
  if (shareBtn && shareSheet) {
    var shareQr = document.getElementById('shareQr')
    var shareUrl = document.getElementById('shareUrl')
    var shareNative = document.getElementById('shareNativeBtn')
    var shareCopy = document.getElementById('shareCopyBtn')
    var shareCopyHint = document.getElementById('shareCopyHint')
    var shareQrHint = document.getElementById('shareQrHint')
    /* Two modes: the room link (members only), or "Share a copy" — a link
       that gives anyone their own copy of this room in one of their groups
       (POST /api/rooms/:slug/share-link → { url, token }). */
    var shareMode = 'link'
    var copyLinkUrl = ''
    var copyLinkBusy = false
    function currentShareUrl() {
      return shareMode === 'copy' ? copyLinkUrl : roomUrl
    }
    function showShareUrl(url) {
      if (shareQr) shareQr.innerHTML = url && window.QR ? window.QR.svg(url, 4) : ''
      if (shareUrl) shareUrl.value = url || ''
      if (shareCopy) shareCopy.disabled = !url
      if (shareNative) shareNative.disabled = !url
    }
    function setShareMode(mode) {
      shareMode = mode
      shareSheet.querySelectorAll('[data-share-mode]').forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-share-mode') === mode)
      })
      if (shareCopyHint) shareCopyHint.hidden = mode !== 'copy'
      if (shareQrHint) shareQrHint.hidden = mode === 'copy'
      if (mode === 'link' || copyLinkUrl) return showShareUrl(currentShareUrl())
      showShareUrl('')
      if (copyLinkBusy) return
      copyLinkBusy = true
      if (shareQr) shareQr.innerHTML = '<div class="spinner"></div>'
      api('POST', '/api/rooms/' + encodeURIComponent(slug) + '/share-link', {})
        .then(function (d) {
          copyLinkUrl = (d && d.url) || ''
          if (shareMode === 'copy') showShareUrl(copyLinkUrl)
        })
        .catch(function (err) {
          if (shareMode === 'copy') showShareUrl('')
          toast(errText(err), 'error')
        })
        .then(function () {
          copyLinkBusy = false
        })
    }
    shareSheet.querySelectorAll('[data-share-mode]').forEach(function (b) {
      b.addEventListener('click', function () {
        setShareMode(b.getAttribute('data-share-mode'))
      })
    })
    shareBtn.addEventListener('click', function () {
      setShareMode('link')
      openSheet(shareSheet)
    })
    if (shareNative && navigator.share) {
      shareNative.hidden = false
      shareNative.addEventListener('click', function () {
        var url = currentShareUrl()
        if (url) navigator.share({ title: document.getElementById('roomTitle').textContent, url: url }).catch(function () {})
      })
    }
    if (shareCopy) shareCopy.addEventListener('click', function () { if (currentShareUrl()) copyText(currentShareUrl()) })
    if (shareUrl) shareUrl.addEventListener('focus', function () { shareUrl.select() })
  }

  function copyText(url) {
    {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () {
          showToast(T('app.linkCopied'))
        }).catch(function () {
          showToast(T('room.copyFailed'), 'error')
        })
      } else {
        // Fallback for non-HTTPS contexts.
        var ta = document.createElement('textarea')
        ta.value = url
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        try {
          document.execCommand('copy')
          showToast(T('app.linkCopied'))
        } catch (e) {
          showToast(T('room.copyFailed'), 'error')
        }
        document.body.removeChild(ta)
      }
    }
  }

  /* ---- Move room to another group (creator or group owner only) ---------- */

  var moveBtn = document.getElementById('moveBtn')
  var moveSheet = document.getElementById('moveSheet')
  var moveList = document.getElementById('moveList')
  var myGroups = []
  function canManage() {
    var uid = Number(window.USER_ID)
    if (!uid) return false
    if (window.ROOM_CREATED_BY === uid) return true
    return myGroups.some(function (g) {
      return g.id === window.ROOM_GROUP_ID && g.role === 'owner'
    })
  }
  function loadGroups() {
    return api('GET', '/api/groups').then(function (d) {
      myGroups = (d && d.groups) || []
      if (moveBtn) moveBtn.hidden = !canManage()
      renderDeleteBtn()
      return myGroups
    })
  }
  /** "Delete" (the whole room): its creator, the group owner, or the `delete` privilege. */
  function renderDeleteBtn() {
    if (deleteBtn) deleteBtn.hidden = !!window.USER_ID && !canManage() && !(Room.canDo && Room.canDo('delete'))
  }
  function renderMoveList() {
    moveList.innerHTML = ''
    var others = myGroups.filter(function (g) { return g.id !== window.ROOM_GROUP_ID })
    if (!others.length) {
      moveList.innerHTML = '<p class="empty">' + esc(T('app.noOtherGroups')) + '</p>'
      return
    }
    others.forEach(function (g) {
      var row = document.createElement('button')
      row.type = 'button'
      row.className = 'list-row move-row'
      row.innerHTML =
        '<span class="avatar">' + esc((g.name || '?').charAt(0).toUpperCase()) + '</span>' +
        '<span class="list-row-main"><span class="list-row-title">' + esc(g.name) + '</span>' +
        '<span class="list-row-sub">' + esc(g.memberCount + ' ' + T('app.membersCount')) + '</span></span>'
      row.addEventListener('click', function () {
        row.disabled = true
        api('PATCH', '/api/rooms/' + encodeURIComponent(slug), { groupId: g.id })
          .then(function () {
            window.ROOM_GROUP_ID = g.id
            var back = document.querySelector('.room-back')
            if (back) back.setAttribute('href', '/group/' + g.id)
            moveSheet.close()
            toast(T('room.moveDone', { name: g.name }), 'success')
            if (moveBtn) moveBtn.hidden = !canManage()
            renderDeleteBtn()
          })
          .catch(function (err) {
            row.disabled = false
            toast(err && err.message === 'not_room_manager' ? T('room.notRoomManager') : errText(err), 'error')
          })
      })
      moveList.appendChild(row)
    })
  }
  if (moveBtn && moveSheet && window.USER_ID) {
    loadGroups().catch(function () {})
    moveBtn.addEventListener('click', function () {
      loadGroups()
        .then(function () {
          renderMoveList()
          openSheet(moveSheet)
        })
        .catch(function (err) { toast(errText(err), 'error') })
    })
  }

  /* ------------------------------------------------------------------------
     Display name — ask through a styled overlay, store in localStorage
     ------------------------------------------------------------------------ */

  var DISPLAY_NAME_KEY = 'wp_display_name_' + slug

  /** Per-room name, else the global default saved on the Settings page. */
  function getDisplayName() {
    try {
      return localStorage.getItem(DISPLAY_NAME_KEY) || localStorage.getItem('wp_display_name')
    } catch (e) {
      return null
    }
  }

  /** Puts this room first in the group page's "Recent" list (max 30). */
  function rememberRecent() {
    var uid = window.USER_ID
    if (!uid) return
    try {
      var key = 'wp_recent_' + uid
      var list = JSON.parse(localStorage.getItem(key) || '[]')
      if (!Array.isArray(list)) list = []
      list = list.filter(function (s) {
        return s !== slug
      })
      list.unshift(slug)
      localStorage.setItem(key, JSON.stringify(list.slice(0, 30)))
    } catch (e) {}
  }
  Room.on('joined', rememberRecent)

  function setDisplayName(name) {
    try {
      localStorage.setItem(DISPLAY_NAME_KEY, name)
    } catch (e) {}
  }

  /* ---- Join overlay — replaces the old prompt() + room_locked page ------ */

  var joinOverlay = document.getElementById('joinOverlay')
  var joinName = document.getElementById('joinName')
  var joinPassword = document.getElementById('joinPassword')
  var joinPasswordField = document.getElementById('joinPasswordField')
  var joinBtn = document.getElementById('joinBtn')
  var joinError = document.getElementById('joinError')

  /**
   * If a display name is already stored (returning visitor) and there's no
   * password to enter, skip the join overlay. Otherwise show it.
   */
  var hasStoredName = !!getDisplayName()
  var needsPassword = window.ROOM_HAS_PASSWORD && !window.ROOM_UNLOCKED
  if ((!hasStoredName || needsPassword) && joinOverlay) {
    joinOverlay.classList.add('is-visible')
  }

  /* First visit without any saved name: suggest the account name. */
  if (!hasStoredName && joinName && joinName.getAttribute('data-default')) {
    joinName.value = joinName.getAttribute('data-default')
    if (joinPasswordField) joinPasswordField.hidden = !needsPassword
  }

  /* Pre-fill the name if returning. */
  if (hasStoredName && joinName) {
    joinName.value = getDisplayName()
    /* Reveal the password field if the room is locked. */
    if (joinPasswordField) {
      joinPasswordField.hidden = !needsPassword
    }
  }

  /* Reveal the password field once the user starts typing a name. */
  if (joinPasswordField) {
    joinName.addEventListener('input', function () {
      joinPasswordField.hidden = joinName.value.trim().length === 0
    })
  }

  function submitJoin() {
    var name = joinName ? joinName.value.trim() : ''
    if (!name) {
      if (joinError) {
        joinError.textContent = T('room.enterNameError')
        joinError.hidden = false
      }
      return
    }

    if (joinBtn) {
      joinBtn.disabled = true
      joinBtn.textContent = T('room.joining')
    }

    function enterRoom() {
      setDisplayName(name.slice(0, 30))
      socket.emit('set_name', { name: name })

      // Establish a user gesture context so the subsequent video.play()
      // from the sync handler is not blocked by browser autoplay policy.
      if (video) {
        video.play().catch(function () {})
      }

      socket.emit('join_room', { roomSlug: slug, media: 1 })
      // From now on a reconnect re-joins by itself.
      hasStoredName = true
      needsPassword = false
      Room.emit('joined')
      if (joinOverlay) joinOverlay.classList.remove('is-visible')
      if (joinBtn) {
        joinBtn.disabled = false
        joinBtn.textContent = T('app.join')
      }
    }

    // If the room is password-protected and not yet unlocked, POST to the
    // unlock endpoint first.
    if (
      window.ROOM_HAS_PASSWORD &&
      !window.ROOM_UNLOCKED &&
      joinPassword &&
      joinPasswordField &&
      !joinPasswordField.hidden
    ) {
      var password = joinPassword.value
      if (!password) {
        if (joinError) {
          joinError.textContent = T('room.enterPasswordError')
          joinError.hidden = false
        }
        if (joinBtn) {
          joinBtn.disabled = false
          joinBtn.textContent = T('app.join')
        }
        return
      }

      var xhr = new XMLHttpRequest()
      xhr.open('POST', '/room/' + encodeURIComponent(slug) + '/unlock')
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest')
      xhr.setRequestHeader('Accept', 'application/json')
      xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded')
      xhr.addEventListener('load', function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          enterRoom()
        } else {
          var res = {}
          try {
            res = JSON.parse(xhr.responseText)
          } catch (e) {}
          if (joinError) {
            joinError.textContent = res.error || T('app.incorrectPassword')
            joinError.hidden = false
          }
          if (joinBtn) {
            joinBtn.disabled = false
            joinBtn.textContent = T('app.join')
          }
        }
      })
      xhr.addEventListener('error', function () {
        if (joinError) {
          joinError.textContent = T('room.networkError')
          joinError.hidden = false
        }
        if (joinBtn) {
          joinBtn.disabled = false
          joinBtn.textContent = T('app.join')
        }
      })
      xhr.send('password=' + encodeURIComponent(password))
    } else {
      enterRoom()
    }
  }

  if (joinBtn) {
    joinBtn.addEventListener('click', submitJoin)
  }

  /* Also submit on Enter key in either input. */
  if (joinName) {
    joinName.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault()
        submitJoin()
      }
    })
  }
  if (joinPassword) {
    joinPassword.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault()
        submitJoin()
      }
    })
  }



  /* ------------------------------------------------------------------------
     User presence — who's watching popover
     ------------------------------------------------------------------------ */

  var presenceBtn = document.getElementById('presenceBtn')
  var presencePopover = document.getElementById('presencePopover')
  var presenceList = document.getElementById('presenceList')
  var presenceAvatars = document.getElementById('presenceAvatars')
  var presenceCount = document.getElementById('presenceCount')

  var AVATAR_COLORS = ['#2dd4bf', '#f87171', '#60a5fa', '#fbbf24', '#a78bfa', '#34d399', '#fb923c', '#e879f9']

  function avatarColor(name) {
    var hash = 0
    for (var i = 0; i < name.length; i++) {
      hash = name.charCodeAt(i) + ((hash << 5) - hash)
    }
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]
  }

  function updatePresence(users) {
    if (!presenceList || !presenceAvatars || !presenceCount) return

    presenceCount.textContent = users.length

    // Show up to 3 avatar circles.
    var maxAvatars = 3
    presenceAvatars.innerHTML = ''
    users.slice(0, maxAvatars).forEach(function (u) {
      var span = document.createElement('span')
      span.className = 'presence-avatar'
      span.textContent = (u.name.charAt(0) || '?').toUpperCase()
      span.style.background = avatarColor(u.name)
      span.title = u.name
      presenceAvatars.appendChild(span)
    })
    if (users.length > maxAvatars) {
      var more = document.createElement('span')
      more.className = 'presence-avatar presence-avatar--more'
      more.textContent = '+' + (users.length - maxAvatars)
      presenceAvatars.appendChild(more)
    }

    // Popover list.
    presenceList.innerHTML = ''
    if (users.length === 0) {
      var empty = document.createElement('div')
      empty.className = 'presence-list-empty'
      empty.textContent = T('app.noOneWatching')
      presenceList.appendChild(empty)
      return
    }
    users.forEach(function (u) {
      var row = document.createElement('div')
      row.className = 'presence-row'
      var dot = document.createElement('span')
      dot.className = 'presence-row-avatar'
      dot.textContent = (u.name.charAt(0) || '?').toUpperCase()
      dot.style.background = avatarColor(u.name)
      row.appendChild(dot)
      var label = document.createElement('span')
      label.className = 'presence-row-name'
      label.textContent = u.name
      row.appendChild(label)
      presenceList.appendChild(row)
    })
  }

  /* ---- Viewers tab (with talking / waiting marks) ------------------------ */

  var viewersList = document.getElementById('viewersList')
  var viewersTabCount = document.getElementById('viewersTabCount')
  var currentUsers = []
  var speakingIds = {}
  var waitingIds = {}
  var handIds = {}

  function renderViewers() {
    if (viewersTabCount) viewersTabCount.textContent = currentUsers.length
    if (!viewersList) return
    viewersList.innerHTML = ''
    if (!currentUsers.length) {
      var empty = document.createElement('p')
      empty.className = 'viewers-empty'
      empty.textContent = T('app.noOneWatching')
      viewersList.appendChild(empty)
      return
    }
    currentUsers.forEach(function (u) {
      var row = document.createElement('div')
      row.className = 'viewer-row'
      var av = document.createElement('span')
      av.className = 'viewer-avatar'
      av.textContent = (u.name.charAt(0) || '?').toUpperCase()
      av.style.background = avatarColor(u.name)
      row.appendChild(av)
      var name = document.createElement('span')
      name.className = 'viewer-name'
      name.textContent = u.name + (u.id === socket.id ? ' (' + T('app.you') + ')' : '')
      row.appendChild(name)
      if (handIds[u.id]) {
        var hand = document.createElement('span')
        hand.className = 'viewer-mark viewer-mark--hand'
        hand.innerHTML = icon('hand')
        hand.title = T('room.raiseHand')
        row.appendChild(hand)
      }
      if (speakingIds[u.id]) {
        var mic = document.createElement('span')
        mic.className = 'viewer-mark viewer-mark--talking'
        mic.innerHTML = icon('mic')
        mic.title = T('app.speaking')
        row.appendChild(mic)
      } else if (waitingIds[u.id]) {
        var wait = document.createElement('span')
        wait.className = 'viewer-mark viewer-mark--waiting'
        wait.innerHTML = icon('hourglass')
        wait.title = T('app.youAreBuffering')
        row.appendChild(wait)
      }
      viewersList.appendChild(row)
    })
  }

  Room.on('speakers', function (ids) {
    speakingIds = {}
    ;(ids || []).forEach(function (id) { speakingIds[id] = true })
    renderViewers()
  })
  Room.on('waiting', function (users) {
    waitingIds = {}
    ;(users || []).forEach(function (u) { if (u && u.id) waitingIds[u.id] = true })
    renderViewers()
  })

  /* ---- "X joined / left" pills ------------------------------------------
     The server only sends the full list, so joins/leaves are inferred by
     diffing socket ids. The first snapshot (our own join) is silent, and so
     is a full id turnover (a reconnect re-keys every socket). */

  var noticeHost = document.getElementById('presenceNotices')
  var knownIds = null
  var prevUsers = []

  function showNotice(name, joined) {
    if (!noticeHost || !String(name || '').trim()) return
    Room.emit('notice', { name: name, joined: joined })
    var pill = document.createElement('div')
    pill.className = 'presence-notice'
    var av = document.createElement('span')
    av.className = 'presence-notice-avatar'
    av.textContent = name.charAt(0).toUpperCase()
    av.style.background = avatarColor(name)
    var who = document.createElement('b')
    who.textContent = name
    who.style.color = avatarColor(name)
    pill.appendChild(av)
    pill.appendChild(who)
    pill.appendChild(document.createTextNode(' ' + T(joined ? 'app.userJoined' : 'app.userLeft')))
    noticeHost.appendChild(pill)
    while (noticeHost.children.length > 3) noticeHost.removeChild(noticeHost.firstChild)
    setTimeout(function () {
      pill.classList.add('is-leaving')
      setTimeout(function () { pill.remove() }, 500)
    }, 2700)
  }

  function diffPresence(users) {
    var ids = {}
    users.forEach(function (u) { ids[u.id] = true })
    if (knownIds) {
      var overlap = Object.keys(knownIds).some(function (id) { return ids[id] })
      var reconnect = Object.keys(knownIds).length > 0 && !overlap
      if (!reconnect) {
        users.forEach(function (u) {
          if (!knownIds[u.id] && u.id !== socket.id) showNotice(u.name, true)
        })
        prevUsers.forEach(function (u) {
          if (!ids[u.id] && u.id !== socket.id) showNotice(u.name, false)
        })
      }
    }
    knownIds = ids
    prevUsers = users
  }

  socket.on('room_users', function (data) {
    if (!data || !Array.isArray(data.users)) return
    updatePresence(data.users)
    currentUsers = data.users
    renderViewers()
    diffPresence(data.users)
    Room.emit('presence', data.users)
  })
  renderViewers()

  /* ---- Raise hand ---------------------------------------------------------
     The button raises / lowers this viewer's hand. When someone raises one,
     everyone else gets an alert inside the player (so it shows in
     fullscreen too) with a short chime; the chip in the corner and the
     viewers list show whose hands are up until they are lowered. */

  ;(function () {
    var btn = document.getElementById('handBtn')
    var chip = document.getElementById('handsChip')
    var up = false

    function avatarEl(name, url, cls) {
      var el
      if (url) {
        el = document.createElement('img')
        el.src = url
        el.alt = ''
        el.referrerPolicy = 'no-referrer'
      } else {
        el = document.createElement('span')
        el.textContent = (String(name || '?').charAt(0) || '?').toUpperCase()
      }
      el.className = cls
      el.style.background = avatarColor(String(name || ''))
      return el
    }

    function chime() {
      try {
        var AC = window.AudioContext || window.webkitAudioContext
        if (!AC) return
        var ac = chime.ctx || (chime.ctx = new AC())
        var t = ac.currentTime
        ;[880, 1320].forEach(function (f, i) {
          var o = ac.createOscillator()
          var g = ac.createGain()
          o.frequency.value = f
          g.gain.setValueAtTime(0.0001, t + i * 0.14)
          g.gain.exponentialRampToValueAtTime(0.18, t + i * 0.14 + 0.02)
          g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.14 + 0.25)
          o.connect(g).connect(ac.destination)
          o.start(t + i * 0.14)
          o.stop(t + i * 0.14 + 0.3)
        })
      } catch (e) {}
    }

    function setButton() {
      if (!btn) return
      btn.setAttribute('aria-pressed', up ? 'true' : 'false')
      var label = T(up ? 'room.lowerHand' : 'room.raiseHand')
      btn.setAttribute('aria-label', label)
      btn.title = label
    }

    if (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation()
        up = !up
        setButton()
        socket.emit('raise_hand', { up: up })
      })
    }

    socket.on('hands', function (data) {
      var users = data && Array.isArray(data.users) ? data.users : []
      handIds = {}
      users.forEach(function (u) { if (u && u.id) handIds[u.id] = true })
      up = !!handIds[socket.id]
      setButton()
      renderViewers()
      if (!chip) return
      chip.innerHTML = ''
      chip.hidden = users.length === 0
      if (!users.length) return
      chip.insertAdjacentHTML('beforeend', icon('hand'))
      users.slice(0, 3).forEach(function (u) {
        var av = avatarEl(u.name, u.avatarUrl, 'presence-notice-avatar')
        av.title = u.name
        chip.appendChild(av)
      })
      if (users.length > 3) chip.appendChild(document.createTextNode('+' + (users.length - 3)))
    })

    socket.on('hand_raised', function (data) {
      if (!noticeHost || !data || !data.name) return
      var pill = document.createElement('div')
      pill.className = 'presence-notice presence-notice--hand'
      pill.insertAdjacentHTML('beforeend', icon('hand'))
      pill.appendChild(avatarEl(data.name, data.avatarUrl, 'presence-notice-avatar'))
      var who = document.createElement('b')
      who.textContent = data.name
      pill.appendChild(who)
      pill.appendChild(document.createTextNode(' ' + T('room.handRaised')))
      noticeHost.appendChild(pill)
      while (noticeHost.children.length > 3) noticeHost.removeChild(noticeHost.firstChild)
      chime()
      setTimeout(function () {
        pill.classList.add('is-leaving')
        setTimeout(function () { pill.remove() }, 500)
      }, 5000)
    })
  })()

  if (presenceBtn && presencePopover) {
    presenceBtn.addEventListener('click', function (e) {
      e.stopPropagation()
      var hidden = presencePopover.hasAttribute('hidden')
      presencePopover.hidden = !hidden
    })
    document.addEventListener('click', function (e) {
      if (!presenceBtn.contains(e.target) && !presencePopover.contains(e.target)) {
        presencePopover.hidden = true
      }
    })
  }

  /* ------------------------------------------------------------------------
     Emoji reactions — broadcast to the room, float-up animation
     ------------------------------------------------------------------------ */

  var reactionTray = document.getElementById('reactionTray')
  var reactionToggle = document.getElementById('reactionToggle')
  /**
   * Floats an emoji up over the player. Own reactions get no avatar badge;
   * received ones show the sender's initial.
   */
  function floatReaction(emoji, name, mine, replay) {
    var wrapper = document.createElement('span')
    wrapper.className = 'reaction-emoji-wrapper' + (replay ? ' is-replay' : '')
    wrapper.style.left = (10 + Math.random() * 60) + '%'
    var el = document.createElement('span')
    el.className = 'reaction-emoji'
    el.textContent = emoji
    wrapper.appendChild(el)
    if (!mine && name) {
      var avatar = document.createElement('span')
      avatar.className = 'reaction-avatar'
      avatar.textContent = name.charAt(0).toUpperCase()
      avatar.style.background = avatarColor(name)
      avatar.title = name
      wrapper.appendChild(avatar)
    }
    // Replayed from an earlier watch: dimmed, with a small history mark.
    if (replay) wrapper.insertAdjacentHTML('beforeend', '<span class="reaction-replay-mark">' + icon('history') + '</span>')
    player.appendChild(wrapper)
    setTimeout(function () { wrapper.remove() }, mine ? 1600 : 2200)
  }

  /** Sends a reaction to the room and shows it here at once. */
  function sendReaction(emoji) {
    if (!emoji) return
    socket.emit('reaction', { emoji: emoji })
    floatReaction(emoji, '', true)
    Room.emit('reaction', { emoji: emoji, name: Room.displayName(), mine: true })
  }
  Room.sendReaction = sendReaction
  Room.floatReaction = floatReaction

  /**
   * Rebuilds the tray from the room's palette. room_reactions.js replaces
   * this to add the session emojis and the "+" button.
   */
  Room.renderReactionTray = function (list) {
    if (!reactionTray) return
    reactionTray.innerHTML = ''
    ;(list || []).forEach(function (emoji) {
      var btn = document.createElement('button')
      btn.className = 'reaction-btn'
      btn.setAttribute('data-reaction', emoji)
      btn.type = 'button'
      btn.textContent = emoji
      reactionTray.appendChild(btn)
    })
  }

  if (reactionTray) {
    reactionTray.addEventListener('click', function (e) {
      var btn = e.target.closest('.reaction-btn')
      if (!btn) return
      sendReaction(btn.getAttribute('data-reaction'))
    })
  }

  if (reactionToggle && reactionTray) {
    reactionToggle.addEventListener('click', function (e) {
      e.stopPropagation()
      reactionTray.classList.toggle('is-open')
    })
    document.addEventListener('click', function (e) {
      if (
        reactionTray.classList.contains('is-open') &&
        !reactionToggle.contains(e.target) &&
        !reactionTray.contains(e.target)
      ) {
        reactionTray.classList.remove('is-open')
      }
    })
  }

  socket.on('reaction', function (payload) {
    var emoji = payload && typeof payload.emoji === 'string' ? payload.emoji : null
    if (!emoji) return
    var name = payload && typeof payload.name === 'string' ? payload.name : ''
    floatReaction(emoji, name, false)
    Room.emit('reaction', { emoji: emoji, name: name, mine: false })
  })

  /* ------------------------------------------------------------------------
     Collaborative drawing — pen tool over the video
     ------------------------------------------------------------------------
     A port of the mobile app's draw layer. Every viewer's strokes (this
     device's local echo plus relayed `draw` events) render on one canvas;
     each finished line lingers then fades in place. While draw mode is on,
     pointer drags are captured, normalized 0..1 against the player box, and
     streamed as `draw` segments (throttled ~25/s) so others watch the line
     form. Colors, widths and fade timing match the app exactly.
     ------------------------------------------------------------------------ */

  ;(function () {
    var canvas = document.getElementById('drawCanvas')
    var toggle = document.getElementById('drawToggle')
    var palette = document.getElementById('drawPalette')
    var paletteClose = document.getElementById('drawPaletteClose')
    if (!canvas || !toggle) return
    var ctx = canvas.getContext('2d')

    var LINGER_MS = 1800
    var FADE_MS = 800
    var MAX_ALIVE_MS = 10000
    var THROTTLE_MS = 40
    var STROKE_WIDTH = 4

    var active = false
    var color = '#FF5252'
    /** Active strokes keyed by `senderId:strokeId`. */
    var strokes = {}
    /** Sender socket id → key of their newest stroke (gets the name badge). */
    var latestBySender = {}
    /** Avatar pictures for the badge, by URL. */
    var badgeImages = {}

    /* Who is drawing: their picture (or initial) and name at the pen tip. */
    function drawBadge(s, w, h, op) {
      var p = s.points[s.points.length - 1]
      var name = String(s.who.name || '')
      if (!name) return
      var x = Math.min(w - 16, Math.max(16, p.x * w + 16))
      var y = Math.min(h - 16, Math.max(16, p.y * h + 16))
      var r = 12
      ctx.globalAlpha = op
      ctx.beginPath()
      ctx.arc(x, y, r + 2, 0, Math.PI * 2)
      ctx.fillStyle = s.color
      ctx.fill()
      var url = null
      for (var i = 0; i < currentUsers.length; i++) {
        if (currentUsers[i].id === s.who.id) { url = currentUsers[i].avatarUrl || null; break }
      }
      var img = url ? badgeImages[url] : null
      if (url && !img) {
        img = badgeImages[url] = new Image()
        img.referrerPolicy = 'no-referrer'
        img.onload = ensureRender
        img.src = url
      }
      ctx.save()
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.clip()
      if (img && img.complete && img.naturalWidth) {
        ctx.drawImage(img, x - r, y - r, r * 2, r * 2)
      } else {
        ctx.fillStyle = avatarColor(name)
        ctx.fillRect(x - r, y - r, r * 2, r * 2)
        ctx.fillStyle = '#fff'
        ctx.font = '700 11px system-ui, sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(name.charAt(0).toUpperCase(), x, y + 0.5)
      }
      ctx.restore()
      ctx.save()
      ctx.direction = 'ltr'
      ctx.font = '600 12px system-ui, sans-serif'
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'center'
      var label = name.length > 18 ? name.slice(0, 17) + '…' : name
      var pw = ctx.measureText(label).width + 14
      var before = x - r - 6 - pw
      var after = x + r + 6
      // Beside the avatar, on the reading side when there is room.
      var lx = document.documentElement.dir === 'rtl' ? before : after
      if (lx < 0) lx = after
      if (lx + pw > w) lx = before
      ctx.fillStyle = 'rgba(0,0,0,0.6)'
      ctx.beginPath()
      if (ctx.roundRect) ctx.roundRect(lx, y - 10, pw, 20, 10)
      else ctx.rect(lx, y - 10, pw, 20)
      ctx.fill()
      ctx.fillStyle = '#fff'
      ctx.fillText(label, lx + pw / 2, y + 0.5)
      ctx.restore()
      ctx.globalAlpha = 1
    }
    var rafId = null

    /* ---- Canvas sizing (devicePixelRatio-aware) ---- */
    function resize() {
      var rect = canvas.getBoundingClientRect()
      var dpr = window.devicePixelRatio || 1
      canvas.width = Math.max(1, Math.round(rect.width * dpr))
      canvas.height = Math.max(1, Math.round(rect.height * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    window.addEventListener('resize', resize)
    // The player box changes on (un)fullscreen — re-measure after the layout settles.
    document.addEventListener('fullscreenchange', function () { setTimeout(resize, 60) })
    document.addEventListener('webkitfullscreenchange', function () { setTimeout(resize, 60) })
    resize()

    /* ---- Render loop (runs only while strokes exist) ---- */
    function opacityOf(s, now) {
      if (s.doneAt == null) return 1
      var e = now - s.doneAt
      if (e <= LINGER_MS) return 1
      return Math.max(0, 1 - (e - LINGER_MS) / FADE_MS)
    }

    function render() {
      var now = Date.now()
      var rect = canvas.getBoundingClientRect()
      var w = rect.width
      var h = rect.height
      ctx.clearRect(0, 0, w, h)

      var any = false
      Object.keys(strokes).forEach(function (key) {
        var s = strokes[key]
        if (s.doneAt != null) {
          if (now - s.doneAt > LINGER_MS + FADE_MS) { delete strokes[key]; return }
        } else if (now - s.createdAt > MAX_ALIVE_MS) {
          delete strokes[key]; return
        }
        any = true
        var op = opacityOf(s, now)
        if (op <= 0 || !s.points.length) return
        ctx.globalAlpha = op
        ctx.strokeStyle = s.color
        ctx.fillStyle = s.color
        ctx.lineWidth = STROKE_WIDTH
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        if (s.points.length === 1) {
          // A tap with no drag — render a dot.
          ctx.beginPath()
          ctx.arc(s.points[0].x * w, s.points[0].y * h, 2.4, 0, Math.PI * 2)
          ctx.fill()
          return
        }
        ctx.beginPath()
        ctx.moveTo(s.points[0].x * w, s.points[0].y * h)
        for (var i = 1; i < s.points.length; i++) {
          ctx.lineTo(s.points[i].x * w, s.points[i].y * h)
        }
        ctx.stroke()
      })
      ctx.globalAlpha = 1

      Object.keys(latestBySender).forEach(function (id) {
        var s = strokes[latestBySender[id]]
        if (!s) { delete latestBySender[id]; return }
        var op = opacityOf(s, now)
        if (op > 0 && s.points.length) drawBadge(s, w, h, op)
      })

      if (any) {
        rafId = requestAnimationFrame(render)
      } else {
        rafId = null
        ctx.clearRect(0, 0, w, h)
      }
    }

    function ensureRender() {
      if (rafId == null) rafId = requestAnimationFrame(render)
    }

    function addSegment(key, colorHex, pts, done, who) {
      var s = strokes[key]
      if (!s) {
        s = { color: colorHex || '#ffffff', points: [], createdAt: Date.now(), doneAt: null, who: who || null }
        strokes[key] = s
      }
      // The badge follows each drawer's newest line only.
      if (who) latestBySender[who.id] = key
      for (var i = 0; i < pts.length; i++) s.points.push(pts[i])
      if (done && s.doneAt == null) s.doneAt = Date.now()
      ensureRender()
    }

    /* ---- Incoming strokes from other viewers ---- */
    socket.on('draw', function (payload) {
      if (!payload) return
      var id = typeof payload.id === 'string' ? payload.id : ''
      var strokeId = typeof payload.strokeId === 'string' ? payload.strokeId : ''
      if (!strokeId) return
      var pts = []
      if (Array.isArray(payload.points)) {
        payload.points.forEach(function (p) {
          if (Array.isArray(p) && p.length >= 2) pts.push({ x: +p[0], y: +p[1] })
        })
      }
      var who = { id: id, name: typeof payload.name === 'string' ? payload.name : '' }
      addSegment(id + ':' + strokeId, payload.color, pts, payload.done === true, who)
    })

    /* ---- Local drawing — capture, throttle, stream ---- */
    var curStrokeId = null
    var localKey = null
    var pending = []
    var lastFlush = 0

    function newStrokeId() {
      return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
    }

    function normalize(evt) {
      var rect = canvas.getBoundingClientRect()
      var x = rect.width ? (evt.clientX - rect.left) / rect.width : 0
      var y = rect.height ? (evt.clientY - rect.top) / rect.height : 0
      return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) }
    }

    function flush(done) {
      if (!curStrokeId) return
      if (!pending.length && !done) return
      var pts = pending.slice()
      pending = []
      lastFlush = Date.now()
      // Local echo so the drawer sees their own line immediately.
      addSegment(localKey, color, pts, done)
      socket.emit('draw', {
        strokeId: curStrokeId,
        color: color,
        points: pts.map(function (p) { return [p.x, p.y] }),
        done: done,
      })
    }

    function onDown(evt) {
      if (!active) return
      evt.preventDefault()
      curStrokeId = newStrokeId()
      localKey = 'local:' + curStrokeId
      pending = [normalize(evt)]
      flush(false)
      if (canvas.setPointerCapture && evt.pointerId != null) {
        try { canvas.setPointerCapture(evt.pointerId) } catch (e) {}
      }
    }

    function onMove(evt) {
      if (!active || !curStrokeId) return
      evt.preventDefault()
      pending.push(normalize(evt))
      if (Date.now() - lastFlush >= THROTTLE_MS) flush(false)
    }

    function onUp(evt) {
      if (!curStrokeId) return
      if (evt && evt.preventDefault) evt.preventDefault()
      flush(true)
      curStrokeId = null
      localKey = null
    }

    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointercancel', onUp)

    /* ---- Toggle + palette ---- */
    function setActive(on) {
      active = on
      player.classList.toggle('is-drawing', on)
      if (palette) palette.hidden = !on
      toggle.setAttribute('aria-pressed', on ? 'true' : 'false')
      if (!on) onUp(null)
    }

    toggle.addEventListener('click', function (e) {
      e.stopPropagation()
      setActive(!active)
    })

    if (paletteClose) {
      paletteClose.addEventListener('click', function (e) {
        e.stopPropagation()
        setActive(false)
      })
    }

    var swatches = palette ? palette.querySelectorAll('.draw-swatch') : []
    Array.prototype.forEach.call(swatches, function (sw) {
      sw.addEventListener('click', function (e) {
        e.stopPropagation()
        color = sw.getAttribute('data-color') || '#FF5252'
        Array.prototype.forEach.call(swatches, function (o) {
          o.classList.toggle('is-selected', o === sw)
        })
        // Picking a color engages draw mode (matches the app).
        setActive(true)
      })
    })
  })()

  /* ------------------------------------------------------------------------
     Keyboard shortcuts — keyboard-driven player controls
     ------------------------------------------------------------------------ */

  var shortcutsModal = document.getElementById('shortcutsModal')
  var closeShortcutsBtn = document.getElementById('closeShortcutsBtn')

  function openShortcuts() {
    if (shortcutsModal) {
      shortcutsModal.classList.add('is-open')
      shortcutsModal.setAttribute('aria-hidden', 'false')
    }
  }

  function closeShortcuts() {
    if (shortcutsModal) {
      shortcutsModal.classList.remove('is-open')
      shortcutsModal.setAttribute('aria-hidden', 'true')
    }
  }

  if (closeShortcutsBtn) {
    closeShortcutsBtn.addEventListener('click', closeShortcuts)
    shortcutsModal.addEventListener('click', function (e) {
      if (e.target === shortcutsModal) closeShortcuts()
    })
  }

  /* One small note for the volume keys: a held key updates it, never stacks. */
  var volumeNote = null
  var volumeNoteTimer = null
  function showVolumeNote(percent) {
    var host = document.fullscreenElement || document.body
    if (!volumeNote || volumeNote.parentNode !== host) {
      if (volumeNote) volumeNote.remove()
      volumeNote = document.createElement('div')
      volumeNote.className = 'toast'
      host.appendChild(volumeNote)
      volumeNote.offsetHeight
      volumeNote.classList.add('is-visible')
    }
    volumeNote.textContent = T('room.volumeNow', { percent: percent })
    clearTimeout(volumeNoteTimer)
    volumeNoteTimer = setTimeout(function () {
      var el = volumeNote
      volumeNote = null
      el.classList.remove('is-visible')
      setTimeout(function () {
        el.remove()
      }, 300)
    }, 1500)
  }

  document.addEventListener('keydown', function (e) {
    // Ignore when typing in inputs.
    if (e.target.matches('input, textarea, select')) return

    switch (e.key) {
      case ' ':
        e.preventDefault()
        if (playPause) playPause.click()
        break
      case 'ArrowLeft':
        e.preventDefault()
        if (back10) back10.click()
        break
      case 'ArrowRight':
        e.preventDefault()
        if (fwd10) fwd10.click()
        break
      // Up / Down: the movie's volume on this device, 5 % a press.
      case 'ArrowUp':
      case 'ArrowDown':
        if (!video) break
        e.preventDefault()
        setVideoVolume(Math.round(videoVolume * 20 + (e.key === 'ArrowUp' ? 1 : -1)) / 20)
        var volPercent = Math.round(videoVolume * 100)
        var volRange = document.getElementById('videoVolumeRange')
        var volOut = document.getElementById('videoVolumeValue')
        if (volRange) volRange.value = String(volPercent)
        if (volOut) volOut.textContent = volPercent + '%'
        showVolumeNote(volPercent)
        break
      case 'f':
      case 'F':
        fullscreenBtn.click()
        break
      case 'm':
      case 'M':
        // A held key auto-repeats: toggle once per press.
        if (!e.repeat) micBtn.click()
        break
      case 'd':
      case 'D':
        var drawToggleBtn = document.getElementById('drawToggle')
        if (drawToggleBtn) drawToggleBtn.click()
        break
      case 'h':
      case 'H':
        // Hide / show the subtitles on this device.
        if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.target.isContentEditable) break
        if (Room.toggleSubtitles) Room.toggleSubtitles()
        break
      case 'n':
      case 'N':
      case 'p':
      case 'P':
        // Next / previous episode (series rooms), like the buttons beside play.
        if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) break
        if (e.target.isContentEditable) break
        if (stepEpisode(e.key === 'n' || e.key === 'N' ? 1 : -1)) e.preventDefault()
        break
      case '?':
        openShortcuts()
        break
      default:
        // 1..9 send the Nth emoji of the reaction tray (1 = first).
        if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && reactionTray) {
          var reactionBtns = reactionTray.querySelectorAll('.reaction-btn')
          var reactionBtn = reactionBtns[parseInt(e.key, 10) - 1]
          if (reactionBtn) {
            e.preventDefault()
            reactionBtn.click()
          }
        }
    }
  })

  /* ------------------------------------------------------------------------
     Edit room — change name/password through XHR PUT
     ------------------------------------------------------------------------ */

  var editBtn = document.getElementById('editBtn')
  var editModal = document.getElementById('editModal')
  var editName = document.getElementById('editName')
  var editPassword = document.getElementById('editPassword')
  var editCurrentPassword = document.getElementById('editCurrentPassword')
  var editModalError = document.getElementById('editModalError')
  var confirmEdit = document.getElementById('confirmEdit')
  var cancelEdit = document.getElementById('cancelEdit')
  var roomTitle = document.getElementById('roomTitle')

  /* ---- Edit modal emoji picker ---- */

  var editEmojiPicker = document.getElementById('editEmojiPicker')
  var editReactionsInput = document.getElementById('editReactionsInput')
  var editEmojiGrid = document.getElementById('editEmojiGrid')
  var editEmojiToggle = document.getElementById('editEmojiToggle')
  var editEmojiSelected = document.getElementById('editEmojiSelected')
  var editSelectedEmojis = []
  var editSavedReactions = ''
  if (editEmojiPicker) {
    editSavedReactions = editReactionsInput.value
    try { editSelectedEmojis = JSON.parse(editSavedReactions || '[]') } catch (e) {}
    function renderEditSelectedBar() {
      editEmojiSelected.innerHTML = ''
      editSelectedEmojis.forEach(function (emoji) {
        var el = document.createElement('span')
        el.className = 'emoji-selected-item'
        el.textContent = emoji
        el.addEventListener('click', function (e) {
          e.stopPropagation()
          var idx = editSelectedEmojis.indexOf(emoji)
          if (idx !== -1) editSelectedEmojis.splice(idx, 1)
          updateEditEmojis()
        })
        editEmojiSelected.appendChild(el)
      })
    }
    function updateEditEmojis() {
      editReactionsInput.value = JSON.stringify(editSelectedEmojis)
      // The grid is (re)filled from the emoji catalogue by room_reactions.js.
      editEmojiGrid.querySelectorAll('.emoji-opt').forEach(function (btn) {
        btn.classList.toggle('is-selected', editSelectedEmojis.indexOf(btn.getAttribute('data-emoji')) !== -1)
      })
      renderEditSelectedBar()
    }
    Room.refreshEditEmojis = updateEditEmojis
    editEmojiGrid.addEventListener('click', function (e) {
      var btn = e.target.closest('.emoji-opt')
      if (!btn) return
      var emoji = btn.getAttribute('data-emoji')
      var idx = editSelectedEmojis.indexOf(emoji)
      if (idx !== -1) {
        editSelectedEmojis.splice(idx, 1)
      } else if (editSelectedEmojis.length < 8) {
        editSelectedEmojis.push(emoji)
      }
      updateEditEmojis()
    })
    editEmojiToggle.addEventListener('click', function () {
      editEmojiGrid.classList.toggle('is-collapsed')
      editEmojiToggle.textContent = editEmojiGrid.classList.contains('is-collapsed') ? T('room.showAllEmojis') : T('room.hideAllEmojis')
    })
    editEmojiGrid.classList.add('is-collapsed')
    updateEditEmojis()
  }

  if (editBtn && editModal) {
    function openEditModal() {
      // Reset emoji selection to the saved room state
      if (editEmojiPicker) {
        try { editSelectedEmojis = JSON.parse(editSavedReactions || '[]') } catch (e) { editSelectedEmojis = [] }
        if (Room.refreshEditEmojis) Room.refreshEditEmojis()
      }
      editModalError.hidden = true
      editModal.classList.add('is-open')
      editModal.setAttribute('aria-hidden', 'false')
      if (editPassword) editPassword.value = ''
      if (editCurrentPassword) editCurrentPassword.value = ''
      setTimeout(function () { if (editName) editName.focus() }, 30)
    }

    function closeEditModal() {
      editModal.classList.remove('is-open')
      editModal.setAttribute('aria-hidden', 'true')
    }

    editBtn.addEventListener('click', openEditModal)
    if (cancelEdit) cancelEdit.addEventListener('click', closeEditModal)
    editModal.addEventListener('click', function (e) {
      if (e.target === editModal) closeEditModal()
    })

    confirmEdit.addEventListener('click', function () {
      var name = editName ? editName.value.trim() : ''
      if (name.length < 2) {
        editModalError.textContent = T('web.errName')
        editModalError.hidden = false
        return
      }

      var body = new FormData()
      body.append('name', name)
      if (editPassword && editPassword.value) body.append('password', editPassword.value)
      if (editCurrentPassword) body.append('currentPassword', editCurrentPassword.value)
      if (editReactionsInput) body.append('reactions', editReactionsInput.value)

      confirmEdit.disabled = true
      confirmEdit.textContent = T('room.saving')

      var xhr = new XMLHttpRequest()
      xhr.open('PUT', '/room/' + encodeURIComponent(slug))
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest')
      xhr.setRequestHeader('Accept', 'application/json')
      xhr.addEventListener('load', function () {
        confirmEdit.disabled = false
        confirmEdit.textContent = T('app.save')
        var res = {}
        try { res = JSON.parse(xhr.responseText) } catch (e) {}
        if (xhr.status >= 200 && xhr.status < 300 && res.success) {
          if (res.name && roomTitle) roomTitle.textContent = res.name
          if (document.title) document.title = res.name + ' — TeleCinema'
          // Prefer the server's authoritative list — falls back to whatever
          // was in the hidden input if the server didn't echo it back.
          var newEmojis = Array.isArray(res.reactions) ? res.reactions : null
          if (!newEmojis && editReactionsInput) {
            try { newEmojis = JSON.parse(editReactionsInput.value || '[]') } catch (e) { newEmojis = [] }
          }
          if (newEmojis) Room.renderReactionTray(newEmojis)
          // Keep the hidden input in step with what the server actually
          // saved, so a follow-up edit doesn't re-submit the unsaved draft.
          if (editReactionsInput && newEmojis) {
            editReactionsInput.value = JSON.stringify(newEmojis)
          }
          // Remember the saved value so reopening the modal resets correctly
          editSavedReactions = editReactionsInput ? editReactionsInput.value : ''
          closeEditModal()
          showToast(T('room.saved'))
        } else {
          editModalError.textContent = res.error || T('room.saveFailed', { status: xhr.status })
          editModalError.hidden = false
        }
      })
      xhr.addEventListener('error', function () {
        confirmEdit.disabled = false
        confirmEdit.textContent = T('app.save')
        editModalError.textContent = T('room.networkError')
        editModalError.hidden = false
      })
      xhr.send(body)
    })
  }

  /* ------------------------------------------------------------------------
     Fullscreen — toggles the whole player (video + controls) in and out of
     the browser's fullscreen mode, with a Safari (webkit) fallback.
     ------------------------------------------------------------------------ */

  function isFullscreen() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement)
  }

  fullscreenBtn.addEventListener('click', function () {
    try {
      if (isFullscreen()) {
        ;(document.exitFullscreen || document.webkitExitFullscreen).call(document)
      } else {
        var request = player.requestFullscreen || player.webkitRequestFullscreen
        var pending = request.call(player)
        if (pending && pending.catch) pending.catch(function () {})
      }
    } catch (e) {
      /* fullscreen is unavailable — ignore */
    }
  })

  /**
   * While in fullscreen the browser's fullscreen element may not bubble
   * mousemove events in all implementations (especially with an iframe or
   * video covering the surface).  A document-level mousemove guarantees we
   * never lose the ability to bring the controls back.
   */
  var fsMousemove = null

  function onFullscreenChange() {
    var fs = isFullscreen()
    fullscreenBtn.classList.toggle('is-active', fs)
    player.classList.toggle('is-fullscreen', fs)

    if (fs) {
      fsMousemove = function () {
        if (Date.now() < ignoreMouseUntil) return
        scheduleControlsHide()
      }
      document.addEventListener('mousemove', fsMousemove)
    } else if (fsMousemove) {
      document.removeEventListener('mousemove', fsMousemove)
      fsMousemove = null
    }

    scheduleControlsHide()
  }
  document.addEventListener('fullscreenchange', onFullscreenChange)
  document.addEventListener('webkitfullscreenchange', onFullscreenChange)

  /* ------------------------------------------------------------------------
     Auto-hiding controls — both control bars fade away (and the cursor with
     them) after a short idle period with no pointer or touch activity. On a
     mouse, moving the pointer brings them back; on a touchscreen a tap on the
     video toggles them — tap to show, tap again to hide. This happens whether
     the video is playing or paused; the bars only stay up while the talk
     button is held.
     ------------------------------------------------------------------------ */

  var idleTimer = null
  var IDLE_MS = 2800

  /* ------------------------------------------------------------------------
     Touch lock (like the app's lock button): a per-viewer, never-synced
     switch that makes taps on the video and the playback controls (play,
     ±10 s, seek bar, speed) do nothing, so ghost touches can't play, pause or
     seek. Reactions, chat, the mic and the lock button keep working.
     ------------------------------------------------------------------------ */

  var touchLocked = false
  var lockBtn = document.getElementById('lockBtn')
  var LOCKED_TARGETS = '#playPause, #back10, #fwd10, #speedBtn, .controls-row--seek, .player-video, .player-rotor > video'
  function setTouchLock(on) {
    touchLocked = !!on
    player.classList.toggle('is-touch-locked', touchLocked)
    if (lockBtn) {
      setIcon(lockBtn, touchLocked ? 'lock' : 'unlock')
      lockBtn.classList.toggle('is-active', touchLocked)
      var label = T(touchLocked ? 'app.unlockControls' : 'app.lockControls')
      lockBtn.title = label
      lockBtn.setAttribute('aria-label', label)
      lockBtn.setAttribute('aria-pressed', touchLocked ? 'true' : 'false')
    }
    if (touchLocked) showControls()
    else scheduleControlsHide()
  }
  Room.isTouchLocked = function () {
    return touchLocked
  }
  if (lockBtn) {
    setTouchLock(false)
    lockBtn.addEventListener('click', function (e) {
      e.stopPropagation()
      setTouchLock(!touchLocked)
    })
    // Swallow pointer input on the locked controls before their own handlers.
    ;['pointerdown', 'mousedown', 'touchstart', 'click', 'input', 'change'].forEach(function (type) {
      player.addEventListener(
        type,
        function (e) {
          if (!touchLocked) return
          var t = e.target
          if (t && t.closest && t.closest(LOCKED_TARGETS)) {
            e.stopPropagation()
            e.preventDefault()
          }
        },
        true
      )
    })
  }

  function showControls() {
    player.classList.remove('is-idle')
  }

  function hideControls() {
    // While touch-locked the bars stay up so the unlock button is reachable.
    if (touchLocked) return
    // Hide on inactivity regardless of play state (also while the mic is on:
    // it is a toggle and may stay on all film). For
    // external rooms the iframe swallows every `mousemove` over its
    // surface, so a hidden bar could not be brought back without a tap on
    // the (invisible) bar zone itself. Keep the bar up there.
    if (!isExternal) player.classList.add('is-idle')
  }

  function scheduleControlsHide() {
    clearTimeout(idleTimer)
    showControls()
    idleTimer = setTimeout(hideControls, IDLE_MS)
  }

  /**
   * A tap fires synthetic mouse events (mousemove/click) right after the
   * touch ones; this timestamp lets the mouse handlers ignore that echo so a
   * tap-to-hide is not immediately undone by a phantom mousemove.
   */
  var ignoreMouseUntil = 0

  /** True when the tapped element is one of the actual control widgets. */
  function tappedOnControls(node) {
    return !!(node && node.closest && node.closest('.controls, .top-controls, .player-pop, .ep-edge'))
  }

  player.addEventListener('mousemove', function () {
    if (Date.now() < ignoreMouseUntil) return
    scheduleControlsHide()
  })

  player.addEventListener(
    'touchstart',
    function (e) {
      ignoreMouseUntil = Date.now() + 700

      // Taps that land on a button or the seek bar drive that widget and
      // just keep the bars up — they never toggle them away.
      if (tappedOnControls(e.target)) {
        scheduleControlsHide()
        return
      }

      // A tap on the video area toggles the bars: show if hidden, else hide.
      if (player.classList.contains('is-idle')) {
        scheduleControlsHide()
      } else {
        clearTimeout(idleTimer)
        hideControls()
      }
    },
    { passive: true }
  )

  player.addEventListener('mouseleave', function () {
    if (isFullscreen()) return
    clearTimeout(idleTimer)
    hideControls()
  })

  player.addEventListener('click', function (e) {
    // The synthetic click that trails a touch tap is already handled by the
    // touchstart toggle above — ignore it so the bars don't double-toggle.
    if (Date.now() < ignoreMouseUntil) return
    // A click on a control widget (a button or the seek bar) drives that widget
    // and just keeps the bars up — it never toggles them away.
    if (tappedOnControls(e.target)) {
      scheduleControlsHide()
      return
    }
    // A click anywhere else on the video toggles the bars: show if hidden, hide
    // if showing — the desktop counterpart of the tap-to-toggle above.
    if (player.classList.contains('is-idle')) {
      scheduleControlsHide()
    } else {
      clearTimeout(idleTimer)
      hideControls()
      // Stop the trailing mouse activity from instantly bringing them back.
      ignoreMouseUntil = Date.now() + 700
    }
  })

  // Hovering either control bar keeps it open; leaving restarts the timer.
  ;[controls, topControls].forEach(function (bar) {
    if (!bar) return
    bar.addEventListener('mouseenter', function () {
      clearTimeout(idleTimer)
      showControls()
    })
    bar.addEventListener('mouseleave', scheduleControlsHide)
  })

  if (video) {
    video.addEventListener('pause', scheduleControlsHide)
    video.addEventListener('play', scheduleControlsHide)
  }

  // Hide the controls shortly after load even if the viewer never moves.
  scheduleControlsHide()

  /* ------------------------------------------------------------------------
     Voice in the room — two independent paths:

     1. Live talk (the mic button). One press turns the microphone on, the
        next turns it off, like a call. While on, the mic is captured through
        Web Audio, resampled to 16 kHz mono and streamed as raw PCM frames
        (16-bit LE, 640 samples = 40 ms) over the socket: `live_start`, then
        `live_frame` per frame, then `live_end`. Listeners keep a short jitter
        buffer per speaker and mix everyone into one shared AudioContext.

     2. Old push-to-talk clips (`voice_start/chunk/end`). Older app builds
        still send them; they are received and played exactly as before. The
        mic button no longer sends them. Voice messages in chat are separate.
     ------------------------------------------------------------------------ */

  /* Self-contained helpers. They are also copied (via toString) into the
     AudioWorklet module, so they must not use anything outside themselves. */

  /**
   * Mono float samples at `inRate` → Int16 frames of `frameLen` samples at
   * `outRate`. Each output sample is the average of the input samples in its
   * step (a cheap anti-alias filter); the fractional phase carries across
   * calls, so non-integer ratios (44.1 kHz → 16 kHz) stay in time.
   */
  function createLiveDownsampler(inRate, outRate, frameLen, onFrame) {
    var step = inRate / outRate
    var acc = 0
    var n = 0
    var phase = 0
    var frame = new Int16Array(frameLen)
    var fi = 0
    return function (input) {
      for (var i = 0; i < input.length; i++) {
        acc += input[i]
        n++
        phase += 1
        if (phase >= step) {
          phase -= step
          var v = acc / n
          acc = 0
          n = 0
          if (v > 1) v = 1
          else if (v < -1) v = -1
          frame[fi++] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767)
          if (fi === frameLen) {
            onFrame(frame)
            frame = new Int16Array(frameLen)
            fi = 0
          }
        }
      }
    }
  }

  /**
   * Per-speaker jitter buffers + mixer. `push` adds 16 kHz float samples for
   * a speaker; `process` fills one output block at `outRate` with every
   * speaker summed and clamped.
   *  - A speaker starts once its cushion is buffered (180 ms at first). Each
   *    time it runs dry the cushion grows by 60 ms (up to 400 ms); 8 s
   *    without a gap shrinks it by 20 ms (down to 120 ms), so delay stays low
   *    on a good network and the voice stays smooth on a jittery one.
   *  - A backlog far over the cushion (a stall then a burst) skips the oldest
   *    audio, keeping 100 ms above the cushion (stay live).
   *  - 6 ms fades at every start and before running dry: no clicks.
   */
  function createLiveMixer(outRate) {
    var IN_RATE = 16000
    var CAP = 16384 // ring size per speaker (~1 s)
    var MS = 16 // input samples per ms
    var MIN_PRIME = 120 * MS
    var MAX_PRIME = 400 * MS
    var FADE = Math.round(outRate * 0.006) // 6 ms fade in / out: no clicks
    var step = IN_RATE / outRate
    var speakers = {}

    function speaker(id) {
      var s = speakers[id]
      if (!s) {
        s = speakers[id] = { buf: new Float32Array(CAP), r: 0, count: 0, frac: 0, primed: false, wait: 0, ended: false, prime: 180 * MS, calm: 0, gain: 0 }
      }
      return s
    }

    return {
      push: function (id, pcm) {
        var s = speaker(id)
        s.ended = false
        for (var i = 0; i < pcm.length; i++) {
          if (s.count === CAP) {
            s.r = (s.r + 1) % CAP
            s.count--
          }
          s.buf[(s.r + s.count) % CAP] = pcm[i]
          s.count++
        }
        // Far behind (a stall then a burst): skip to just above the target so
        // the talk stays live, without emptying the cushion.
        if (s.count > s.prime + 450 * MS) {
          var keep = s.prime + 100 * MS
          s.r = (s.r + (s.count - keep)) % CAP
          s.count = keep
          s.frac = 0
        }
      },
      end: function (id) {
        if (speakers[id]) speakers[id].ended = true
      },
      clear: function () {
        speakers = {}
      },
      process: function (out) {
        var len = out.length
        var i
        for (i = 0; i < len; i++) out[i] = 0
        for (var id in speakers) {
          var s = speakers[id]
          if (!s.primed) {
            if (s.count === 0) {
              s.wait = 0
              if (s.ended) delete speakers[id]
              continue
            }
            s.wait += len
            // Start once the cushion is full (or the word ended / we waited
            // long enough that a short word still plays).
            if (s.count < s.prime && s.wait < outRate * 0.25 && !s.ended) continue
            s.primed = true
            s.wait = 0
            s.gain = 0
          }
          // Steady for 8 s: allow a smaller cushion (lower delay).
          s.calm += len
          if (s.calm > outRate * 8 && s.prime > MIN_PRIME) {
            s.prime -= 20 * MS
            s.calm = 0
          }
          for (i = 0; i < len; i++) {
            if (s.count === 0) {
              // Ran dry: a bigger cushion next time, then buffer up again.
              s.primed = false
              s.frac = 0
              s.calm = 0
              if (!s.ended && s.prime < MAX_PRIME) s.prime += 60 * MS
              break
            }
            // Fade in after a start, fade out when about to run dry.
            var left = s.count / step
            var g = s.gain < 1 ? (s.gain = Math.min(1, s.gain + 1 / FADE)) : 1
            if (left < FADE) g = Math.min(g, left / FADE)
            var a = s.buf[s.r]
            var b = s.count > 1 ? s.buf[(s.r + 1) % CAP] : a
            out[i] += (a + (b - a) * s.frac) * g
            s.frac += step
            while (s.frac >= 1 && s.count > 0) {
              s.frac -= 1
              s.r = (s.r + 1) % CAP
              s.count--
            }
          }
          if (s.ended && s.count === 0) delete speakers[id]
        }
        for (i = 0; i < len; i++) {
          if (out[i] > 1) out[i] = 1
          else if (out[i] < -1) out[i] = -1
        }
      },
    }
  }

  function setupVoice() {
    if (!micBtn) return

    var LIVE_RATE = 16000
    var LIVE_FRAME = 640 // samples per frame (40 ms)
    var GATE_RMS = 0.008 // ~ -42 dBFS: below this a frame counts as silence
    var GATE_HANGOVER = 10 // keep sending 10 silent frames (400 ms) after voice

    var AC = window.AudioContext || window.webkitAudioContext

    /* ---- One shared AudioContext (capture + playback) -------------------- */

    var actx = null
    function audioCtx() {
      if (!actx && AC) {
        try {
          actx = new AC()
        } catch (e) {
          actx = null
        }
      }
      return actx
    }
    function resumeAudio() {
      var c = audioCtx()
      if (c && c.state === 'suspended' && c.resume) {
        var p = c.resume()
        if (p && p.catch) p.catch(function () {})
      }
    }
    // Browsers start audio only after a user gesture: resume on any of them
    // (also after the OS suspends it). Until then live audio is skipped.
    ;['pointerdown', 'keydown', 'touchend'].forEach(function (type) {
      document.addEventListener(type, resumeAudio, true)
    })

    var WORKLET_SRC =
      createLiveDownsampler.toString() +
      '\n' +
      createLiveMixer.toString() +
      '\n' +
      'class TcLiveCapture extends AudioWorkletProcessor {\n' +
      '  constructor(options) {\n' +
      '    super()\n' +
      '    var port = this.port\n' +
      '    var o = options.processorOptions\n' +
      '    this.ds = createLiveDownsampler(sampleRate, o.outRate, o.frameLen, function (f) { port.postMessage(f.buffer, [f.buffer]) })\n' +
      '  }\n' +
      '  process(inputs) {\n' +
      '    var ch = inputs[0] && inputs[0][0]\n' +
      '    if (ch) this.ds(ch)\n' +
      '    return true\n' +
      '  }\n' +
      '}\n' +
      "registerProcessor('tc-live-capture', TcLiveCapture)\n" +
      'class TcLiveMix extends AudioWorkletProcessor {\n' +
      '  constructor() {\n' +
      '    super()\n' +
      '    var m = (this.mix = createLiveMixer(sampleRate))\n' +
      '    this.port.onmessage = function (e) {\n' +
      '      var d = e.data\n' +
      "      if (d.t === 'push') m.push(d.id, d.pcm)\n" +
      "      else if (d.t === 'end') m.end(d.id)\n" +
      "      else if (d.t === 'clear') m.clear()\n" +
      '    }\n' +
      '  }\n' +
      '  process(inputs, outputs) {\n' +
      '    var out = outputs[0]\n' +
      '    if (out && out[0]) {\n' +
      '      this.mix.process(out[0])\n' +
      '      for (var c = 1; c < out.length; c++) out[c].set(out[0])\n' +
      '    }\n' +
      '    return true\n' +
      '  }\n' +
      '}\n' +
      "registerProcessor('tc-live-mix', TcLiveMix)\n"

    var workletPromise = null
    // Resolves when both processors are registered; rejects when AudioWorklet
    // is missing or the Blob module is blocked (callers fall back to
    // ScriptProcessorNode).
    function loadWorklet(c) {
      if (!c.audioWorklet || typeof window.AudioWorkletNode === 'undefined') {
        return Promise.reject(new Error('no AudioWorklet'))
      }
      if (!workletPromise) {
        var url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }))
        workletPromise = c.audioWorklet.addModule(url)
        var revoke = function () {
          URL.revokeObjectURL(url)
        }
        workletPromise.then(revoke, revoke)
      }
      return workletPromise
    }

    /* ---- Sending: live microphone ---------------------------------------- */

    var canTalk = !!(AC && navigator.mediaDevices && navigator.mediaDevices.getUserMedia)
    var cap = null // open capture graph: { stream, source, node, sink }
    var capGen = 0 // bumps on every on/off, so late promises drop out
    var liveAnnounced = false // `live_start` sent on this connection
    var silentFrames = GATE_HANGOVER + 1
    var lastFrame = null // the frame before voice returned (sent as lead-in)

    function setMicUi(on) {
      micBtn.classList.toggle('is-talking', on)
      micBtn.setAttribute('aria-pressed', on ? 'true' : 'false')
    }

    if (!canTalk) {
      micBtn.disabled = true
      micBtn.title = T('room.voiceUnsupported')
    } else {
      setMicUi(false)
    }

    function stopStream(stream) {
      if (!stream) return
      stream.getTracks().forEach(function (t) {
        t.stop()
      })
    }

    function announceLive() {
      if (!isTalking || !cap || !cap.node || !media.connected()) return
      media.emit('live_start')
      liveAnnounced = true
      silentFrames = GATE_HANGOVER + 1
      lastFrame = null
    }

    // Plain emit (a volatile one is discarded while the transport is busy,
    // e.g. the second of two frames sent in the same tick). To stay live on a
    // slow uplink, skip the frame once ~320 ms is already waiting to go out.
    function sendFrame(buf) {
      if (media.queued() > 8) return
      try {
        media.emit('live_frame', buf)
      } catch (e) {}
    }

    // One 640-sample Int16 frame from the capture node.
    function onLiveFrame(buf) {
      if (!liveAnnounced || !media.connected() || !buf || buf.byteLength !== LIVE_FRAME * 2) return
      var s = new Int16Array(buf)
      var sum = 0
      for (var i = 0; i < s.length; i++) sum += s[i] * s[i]
      var rms = Math.sqrt(sum / s.length) / 32768
      if (rms >= GATE_RMS) {
        // Voice (again): send the quiet frame just before it too, so the
        // start of the word is not clipped.
        if (silentFrames > GATE_HANGOVER && lastFrame) sendFrame(lastFrame)
        silentFrames = 0
      } else {
        silentFrames++
      }
      if (silentFrames > GATE_HANGOVER) {
        lastFrame = buf
        return
      }
      lastFrame = null
      sendFrame(buf)
    }

    function closeCapture() {
      var c = cap
      cap = null
      if (!c) return
      try {
        c.source.disconnect()
      } catch (e) {}
      if (c.node) {
        try {
          c.node.disconnect()
        } catch (e) {}
        if (c.node.port) c.node.port.onmessage = null
        c.node.onaudioprocess = null
      }
      try {
        c.sink.disconnect()
      } catch (e) {}
      stopStream(c.stream)
    }

    function openCapture(stream) {
      var ctx = audioCtx()
      var c = { stream: stream, source: ctx.createMediaStreamSource(stream), node: null, sink: ctx.createGain() }
      cap = c
      // Keeps the capture node pulled by the graph without playing the mic back.
      c.sink.gain.value = 0
      c.sink.connect(ctx.destination)
      stream.getAudioTracks().forEach(function (t) {
        t.addEventListener('ended', function () {
          if (cap === c) stopLive()
        })
      })

      return loadWorklet(ctx)
        .then(function () {
          if (cap !== c) return
          var node = new AudioWorkletNode(ctx, 'tc-live-capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            channelCount: 1,
            channelCountMode: 'explicit',
            processorOptions: { outRate: LIVE_RATE, frameLen: LIVE_FRAME },
          })
          node.port.onmessage = function (e) {
            if (cap === c) onLiveFrame(e.data)
          }
          c.node = node
        })
        .catch(function () {
          if (cap !== c) return
          var ds = createLiveDownsampler(ctx.sampleRate, LIVE_RATE, LIVE_FRAME, function (f) {
            onLiveFrame(f.buffer)
          })
          var sp = ctx.createScriptProcessor(1024, 1, 1)
          sp.onaudioprocess = function (e) {
            if (cap === c) ds(e.inputBuffer.getChannelData(0))
          }
          c.node = sp
        })
        .then(function () {
          if (cap !== c || !c.node) return
          c.source.connect(c.node)
          c.node.connect(c.sink)
          announceLive()
        })
    }

    function startLive() {
      if (isTalking || !canTalk) return
      isTalking = true
      media.setActive('mic', true)
      setMicUi(true)
      scheduleControlsHide() // show the bar briefly, so a key press is visible
      resumeAudio() // inside the click, so the browser allows it
      var gen = ++capGen
      navigator.mediaDevices
        .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
        .then(function (stream) {
          // Turned off again while the permission prompt was open.
          if (!isTalking || gen !== capGen) return stopStream(stream)
          return openCapture(stream)
        })
        .catch(function () {
          if (gen !== capGen) return
          stopLive()
          if (window.showToast) showToast(T('app.micPermissionDenied'), 'error')
        })
    }

    function stopLive() {
      capGen++
      isTalking = false
      setMicUi(false)
      scheduleControlsHide()
      if (liveAnnounced) media.emit('live_end')
      media.setActive('mic', false)
      liveAnnounced = false
      lastFrame = null
      closeCapture()
    }

    function toggleLive() {
      if (micBtn.disabled) return
      if (isTalking) stopLive()
      else startLive()
    }

    // Click, the M key (micBtn.click()) and Shift+1 ('wp-mic-toggle') all toggle.
    micBtn.addEventListener('click', toggleLive)
    micBtn.addEventListener('wp-mic-toggle', toggleLive)
    // Leaving the page closes the mic.
    window.addEventListener('pagehide', function () {
      if (isTalking) stopLive()
    })

    /* ---- Receiving: who is talking (live + old clips) -------------------- */

    var voicePlayers = {} // old clips: speaker socket id -> playback pipeline
    var liveSpeakers = {} // live talk: socket id -> { name, speaking, timer }

    function refreshIndicator() {
      var list = []
      Object.keys(voicePlayers).forEach(function (id) {
        list.push({ id: id, name: voicePlayers[id].name })
      })
      Object.keys(liveSpeakers).forEach(function (id) {
        if (liveSpeakers[id].speaking && !voicePlayers[id]) list.push({ id: id, name: liveSpeakers[id].name })
      })
      Room.emit(
        'speakers',
        list.map(function (s) {
          return s.id
        })
      )
      voiceIndicator.classList.toggle('is-visible', list.length > 0)
      if (!voiceSpeakerName) return
      if (list.length === 0) {
        voiceSpeakerName.textContent = ''
      } else if (list.length === 1) {
        voiceSpeakerName.textContent = list[0].name + ' ' + T('app.speaking')
      } else if (list.length === 2) {
        voiceSpeakerName.textContent = T('room.twoSpeaking', { a: list[0].name, b: list[1].name })
      } else {
        voiceSpeakerName.textContent = T('room.othersSpeaking', { name: list[0].name, n: list.length - 1 })
      }
    }

    /* ---- Receiving: live talk -------------------------------------------- */

    var mixPost = null // function (msg, transfer) once the mixer runs
    var mixStarting = false
    var mixScript = null // keeps the ScriptProcessor fallback alive

    // Live talk plays through one gain node: the Voice slider.
    function voiceOut(ctx) {
      if (!voiceGain) {
        voiceGain = ctx.createGain()
        voiceGain.gain.value = voiceVolume
        voiceGain.connect(ctx.destination)
      }
      return voiceGain
    }

    function ensureMixer() {
      if (mixPost || mixStarting) return
      var ctx = audioCtx()
      if (!ctx) return
      mixStarting = true
      loadWorklet(ctx)
        .then(function () {
          var node = new AudioWorkletNode(ctx, 'tc-live-mix', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          })
          node.connect(voiceOut(ctx))
          mixPost = function (msg, transfer) {
            node.port.postMessage(msg, transfer || [])
          }
        })
        .catch(function () {
          var mix = createLiveMixer(ctx.sampleRate)
          mixScript = ctx.createScriptProcessor(1024, 1, 1)
          mixScript.onaudioprocess = function (e) {
            mix.process(e.outputBuffer.getChannelData(0))
          }
          mixScript.connect(voiceOut(ctx))
          mixPost = function (msg) {
            if (msg.t === 'push') mix.push(msg.id, msg.pcm)
            else if (msg.t === 'end') mix.end(msg.id)
            else if (msg.t === 'clear') mix.clear()
          }
        })
        .then(function () {
          mixStarting = false
        })
    }

    function presenceName(id) {
      for (var i = 0; i < currentUsers.length; i++) {
        if (currentUsers[i] && currentUsers[i].id === id && currentUsers[i].name) return currentUsers[i].name
      }
      return T('app.anonymous')
    }

    // Idempotent: a repeated live_start (or live_talkers) never resets audio.
    function liveSpeaker(id, name) {
      var s = liveSpeakers[id]
      if (!s) s = liveSpeakers[id] = { name: name || presenceName(id), speaking: false, timer: null }
      else if (name) s.name = name
      return s
    }

    // "Speaking" follows the frames (the sender stops them in silence), so
    // an always-on mic does not show "X speaking" all film long.
    function markSpeaking(id, s) {
      clearTimeout(s.timer)
      s.timer = setTimeout(function () {
        if (liveSpeakers[id] !== s) return
        s.speaking = false
        refreshIndicator()
      }, 600)
      if (!s.speaking) {
        s.speaking = true
        refreshIndicator()
      }
    }

    function removeLiveSpeaker(id) {
      var s = liveSpeakers[id]
      if (!s) return
      clearTimeout(s.timer)
      delete liveSpeakers[id]
      if (mixPost) mixPost({ t: 'end', id: id })
      if (s.speaking) refreshIndicator()
    }

    // Int16 LE bytes → Float32 samples (works for any byte offset).
    function pcmToFloat(bytes) {
      var n = bytes.length >> 1
      var out = new Float32Array(n)
      for (var i = 0; i < n; i++) {
        var v = bytes[2 * i] | (bytes[2 * i + 1] << 8)
        if (v >= 0x8000) v -= 0x10000
        out[i] = v / 32768
      }
      return out
    }

    function playLiveFrame(id, data) {
      var bytes = null
      if (data instanceof ArrayBuffer) bytes = new Uint8Array(data)
      else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      else if (Array.isArray(data)) bytes = new Uint8Array(data)
      if (!bytes || bytes.length < 2) return
      var ctx = actx
      // Not unlocked yet (no gesture): skip quietly; the next gesture resumes.
      if (!ctx || ctx.state !== 'running') return
      ensureMixer()
      if (!mixPost) return
      var pcm = pcmToFloat(bytes)
      mixPost({ t: 'push', id: id, pcm: pcm }, [pcm.buffer])
    }

    media.on('live_start', function (data) {
      if (!data || typeof data.id !== 'string' || data.id === socket.id) return
      liveSpeaker(data.id, data.name)
      // Get the audio path ready before the first frame, if already unlocked.
      if (actx && actx.state === 'running') ensureMixer()
    })

    media.on('live_talkers', function (data) {
      var items = data && Array.isArray(data.items) ? data.items : []
      items.forEach(function (it) {
        if (it && typeof it.id === 'string' && it.id !== socket.id) liveSpeaker(it.id, it.name)
      })
      // Sent right after every (re)join: announce our open mic again.
      if (isTalking) announceLive()
    })

    media.on('live_frame', function (data) {
      if (!data || typeof data.id !== 'string' || data.id === socket.id) return
      var id = data.id
      // Unknown id (missed live_start): create the speaker on the fly.
      var s = liveSpeaker(id)
      markSpeaking(id, s)
      if (typeof Blob !== 'undefined' && data.data instanceof Blob) {
        data.data.arrayBuffer().then(function (buf) {
          if (liveSpeakers[id]) playLiveFrame(id, buf)
        })
      } else {
        playLiveFrame(id, data.data)
      }
    })

    media.on('live_end', function (data) {
      if (!data || typeof data.id !== 'string') return
      removeLiveSpeaker(data.id)
    })

    function forgetLiveSpeakers() {
      // Socket ids change on reconnect: drop every remote live speaker. Our
      // own mic stays on; `live_talkers` after the rejoin re-announces it.
      liveAnnounced = false
      Object.keys(liveSpeakers).forEach(function (id) {
        clearTimeout(liveSpeakers[id].timer)
      })
      liveSpeakers = {}
      if (mixPost) mixPost({ t: 'clear' })
      refreshIndicator()
    }
    socket.on('disconnect', forgetLiveSpeakers)
    // The talk moved to or from a media helper: same thing.
    media.onSwitch(forgetLiveSpeakers)

    /* ---- Receiving: old push-to-talk clips (unchanged) ------------------- */

    if (typeof window.MediaSource === 'undefined') return

    function pump(id) {
      var p = voicePlayers[id]
      if (!p || !p.sourceBuffer || p.sourceBuffer.updating) return

      if (p.queue.length > 0) {
        try {
          p.sourceBuffer.appendBuffer(p.queue.shift())
        } catch (err) {
          destroyPlayer(id)
        }
        return
      }

      if (p.ended) {
        try {
          if (p.mediaSource.readyState === 'open') p.mediaSource.endOfStream()
        } catch (err) {
          /* already closed — nothing to do */
        }
      }
    }

    function destroyPlayer(id) {
      var p = voicePlayers[id]
      if (!p) return
      delete voicePlayers[id]
      try {
        p.audio.pause()
      } catch (e) {}
      try {
        if (p.mediaSource.readyState === 'open') p.mediaSource.endOfStream()
      } catch (e) {}
      try {
        URL.revokeObjectURL(p.objectUrl)
      } catch (e) {}
      refreshIndicator()
    }

    // Web senders stream live (webm, or fragmented MP4 from MediaRecorder,
    // which carries its codec). The app sends whole AAC clips ('audio/aac'):
    // collect those and play the clip at the end, as the app itself does.
    var MP4_STREAM = 'audio/mp4; codecs="mp4a.40.2"'
    function isStreamable(mimeType) {
      if (!mimeType || /webm/i.test(mimeType)) return true
      return /^audio\/mp4;\s*codecs=/i.test(mimeType) && window.MediaSource.isTypeSupported(MP4_STREAM)
    }

    function createBufferedPlayer(id, mimeType, name) {
      destroyPlayer(id)
      voicePlayers[id] = {
        buffered: true,
        parts: [],
        type: /aac|mp4|m4a/i.test(mimeType || '') ? 'audio/mp4' : mimeType,
        name: name || T('app.anonymous'),
        audio: null,
      }
      refreshIndicator()
    }

    function playBuffered(id) {
      var p = voicePlayers[id]
      if (!p || !p.buffered) return
      if (!p.parts.length) return destroyPlayer(id)
      var url = URL.createObjectURL(new Blob(p.parts, { type: p.type }))
      var audio = new Audio(url)
      audio.volume = Math.min(1, voiceVolume)
      p.audio = audio
      p.objectUrl = url
      audio.onended = audio.onerror = function () {
        if (voicePlayers[id] === p) destroyPlayer(id)
      }
      var attempt = audio.play()
      if (attempt && attempt.catch) attempt.catch(function () { destroyPlayer(id) })
    }

    function createPlayer(id, mimeType, name) {
      if (!isStreamable(mimeType)) return createBufferedPlayer(id, mimeType, name)
      destroyPlayer(id)

      var mediaSource = new MediaSource()
      var audio = new Audio()
      audio.volume = Math.min(1, voiceVolume)
      var objectUrl = URL.createObjectURL(mediaSource)
      audio.src = objectUrl
      audio.autoplay = true

      var p = {
        audio: audio,
        mediaSource: mediaSource,
        objectUrl: objectUrl,
        sourceBuffer: null,
        queue: [],
        ended: false,
        name: name || T('app.anonymous'),
      }
      voicePlayers[id] = p

      mediaSource.addEventListener('sourceopen', function () {
        if (voicePlayers[id] !== p) return
        var type = mimeType || 'audio/webm;codecs=opus'
        if (/^audio\/mp4/i.test(type)) type = MP4_STREAM
        if (!window.MediaSource.isTypeSupported(type)) {
          type = 'audio/webm;codecs=opus'
        }
        try {
          var sb = mediaSource.addSourceBuffer(type)
          sb.mode = 'sequence' // play segments back-to-back, ignore timestamps
          sb.addEventListener('updateend', function () {
            pump(id)
          })
          p.sourceBuffer = sb
          pump(id)
        } catch (err) {
          destroyPlayer(id)
        }
      })

      var playAttempt = audio.play()
      if (playAttempt && playAttempt.catch) playAttempt.catch(function () {})
      refreshIndicator()
    }

    function enqueueChunk(id, data) {
      var p = voicePlayers[id]
      if (!p) return
      if (p.buffered) {
        p.parts.push(data)
        return
      }
      p.queue.push(data)
      pump(id)
    }

    socket.on('voice_start', function (data) {
      if (!data || typeof data.id !== 'string') return
      createPlayer(data.id, data.mimeType, data.name || T('app.anonymous'))
    })

    socket.on('voice_chunk', function (data) {
      if (!data || typeof data.id !== 'string' || !voicePlayers[data.id]) return
      var chunk = data.chunk
      if (chunk instanceof Blob) {
        chunk.arrayBuffer().then(function (buf) {
          enqueueChunk(data.id, buf)
        })
      } else if (chunk) {
        enqueueChunk(data.id, chunk)
      }
    })

    socket.on('voice_end', function (data) {
      if (!data || typeof data.id !== 'string') return
      var p = voicePlayers[data.id]
      if (!p) return
      if (p.buffered) return playBuffered(data.id)
      p.ended = true
      pump(data.id)
      // Let the buffered tail finish playing, then tear the pipeline down.
      setTimeout(function () {
        destroyPlayer(data.id)
      }, 4000)
    })
  }

  setupVoice()

  /* ------------------------------------------------------------------------
     Synced playback speed (upload/download rooms only).
     The button cycles through a small list of rates and broadcasts the
     choice as a `control` event with action `rate`. Every other client
     receives a `rate_changed` event and applies the same speed locally.
     ------------------------------------------------------------------------ */

  var speedBtn = document.getElementById('speedBtn')
  if (speedBtn && video) {
    var RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]
    speedBtn.addEventListener('click', function () {
      var idx = RATES.indexOf(currentRate)
      var next = RATES[(idx + 1) % RATES.length] || 1
      applyRate(next)
      socket.emit('control', { action: 'rate', rate: next, currentTime: video.currentTime - syncOffset })
    })
  }

  /* ------------------------------------------------------------------------
     Picture-in-Picture (upload/download rooms only).
     Most modern browsers support `requestPictureInPicture` on a <video>; the
     button is hidden if not. Toggling out of PiP is also supported.
     ------------------------------------------------------------------------ */

  var pipBtn = document.getElementById('pipBtn')
  if (pipBtn && video) {
    var hasDocPip = 'documentPictureInPicture' in window
    if (!hasDocPip && (!document.pictureInPictureEnabled || video.disablePictureInPicture)) {
      pipBtn.hidden = true
    } else {
      pipBtn.addEventListener('click', function () {
        // Chrome/Edge: room_pip.js opens a Document PiP window with the
        // player, chat and reactions inside. Elsewhere: plain video PiP.
        if (typeof Room.openDocumentPip === 'function' && Room.openDocumentPip()) return
        try {
          if (document.pictureInPictureElement) {
            document.exitPictureInPicture()
          } else {
            video.requestPictureInPicture().catch(function () {})
          }
        } catch (e) {
          /* PiP unavailable in this context — silently ignore */
        }
      })
      video.addEventListener('enterpictureinpicture', function () {
        pipBtn.classList.add('is-active')
      })
      video.addEventListener('leavepictureinpicture', function () {
        pipBtn.classList.remove('is-active')
      })
    }
  }

  /* ------------------------------------------------------------------------
     Chat — synchronized real-time messaging per room.
     Server keeps a small ring buffer of recent messages and broadcasts each
     new one to every client (including the sender), so all clients render
     through the same DOM path.
     ------------------------------------------------------------------------ */

  setupChat()

  function setupChat() {
    var chatPanel = document.getElementById('chatPanel')
    var chatToggle = document.getElementById('chatToggle')
    var chatToggleBadge = document.getElementById('chatToggleBadge')
    // In-player chat toggle, shown only in fullscreen (the top-bar one is hidden there).
    var fsChatToggle = document.getElementById('fsChatToggle')
    var fsChatToggleBadge = document.getElementById('fsChatToggleBadge')
    var chatClose = document.getElementById('chatClose')
    var chatMessages = document.getElementById('chatMessages')
    var chatEmpty = document.getElementById('chatEmpty')
    var chatForm = document.getElementById('chatForm')
    var chatInput = document.getElementById('chatInput')
    var chatSend = document.getElementById('chatSend')
    var playerStage = document.getElementById('playerStage')

    if (!chatPanel || !chatForm || !chatInput || !chatMessages) return

    /** Unread message counter — only ticks while the panel is closed. */
    var unread = 0
    /** Cached open state so we don't have to query the class every time. */
    var isOpen = false

    function updateUnreadBadge() {
      var label = unread > 99 ? '99+' : String(unread)
      ;[chatToggleBadge, fsChatToggleBadge].forEach(function (badge) {
        if (!badge) return
        if (unread <= 0) {
          badge.hidden = true
          badge.textContent = '0'
        } else {
          badge.hidden = false
          badge.textContent = label
        }
      })
    }

    function openChat() {
      isOpen = true
      chatPanel.classList.add('is-open')
      if (playerStage) playerStage.classList.add('has-chat-open')
      unread = 0
      updateUnreadBadge()
      // Defer focus so a tap on the toggle doesn't blur the input immediately.
      setTimeout(function () { if (chatPane && !chatPane.hidden) chatInput.focus() }, 50)
      scrollToBottom(true)
    }

    function closeChat() {
      isOpen = false
      chatPanel.classList.remove('is-open')
      if (playerStage) playerStage.classList.remove('has-chat-open')
    }

    function toggleChat() {
      if (isOpen) closeChat()
      else openChat()
    }

    if (chatToggle) chatToggle.addEventListener('click', toggleChat)
    if (fsChatToggle) fsChatToggle.addEventListener('click', toggleChat)
    if (chatClose) chatClose.addEventListener('click', closeChat)

    /* Chat | Viewers tabs inside the side panel (like the app's room page). */
    var chatPane = document.getElementById('chatPane')
    var viewersPane = document.getElementById('viewersPane')
    function showPane(name) {
      chatPanel.querySelectorAll('.chat-tab').forEach(function (t) {
        t.classList.toggle('is-active', t.getAttribute('data-pane') === name)
      })
      if (chatPane) chatPane.hidden = name !== 'chat'
      if (viewersPane) viewersPane.hidden = name !== 'viewers'
    }
    chatPanel.querySelectorAll('.chat-tab').forEach(function (t) {
      t.addEventListener('click', function () {
        showPane(t.getAttribute('data-pane'))
      })
    })
    // The viewer avatars in the top bar open the panel on the Viewers tab.
    Room.showViewers = function () {
      if (!isOpen) openChat()
      showPane('viewers')
    }

    /**
     * Decide whether the messages list is at (or very near) the bottom. If
     * it is, a new message scrolls it down automatically; if the user has
     * scrolled up to read older messages, we leave the scroll position
     * alone and bump the unread counter instead.
     */
    function isPinnedToBottom() {
      var gap = chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight
      return gap < 40
    }

    function scrollToBottom(force) {
      if (force || isPinnedToBottom()) {
        chatMessages.scrollTop = chatMessages.scrollHeight
      }
    }

    function formatTs(ts) {
      var d = new Date(ts)
      var h = d.getHours()
      var m = d.getMinutes()
      return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m
    }

    /** Escape text for safe insertion as innerHTML. */
    function escapeHtml(s) {
      return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
    }

    /** Track the previous author so consecutive messages can be grouped. */
    var lastAuthorId = null

    /**
     * Floating chat overlays — a brief card pinned to the bottom-left of
     * the player showing avatar + name + text for each new message.
     */
    var flyoverHost = document.getElementById('chatFlyovers')
    /** Max overlays visible at once before the oldest fades out early. */
    var FLYOVER_MAX = 4
    /** How long each overlay stays before its fade-out begins (ms). */
    var FLYOVER_LIFETIME = 5200

    function spawnFlyover(msg, isOwn, replay) {
      if (!flyoverHost) return

      // Cap the stack — if there are too many, dismiss the oldest first
      // so the column never pushes into the top controls bar.
      while (flyoverHost.children.length >= FLYOVER_MAX) {
        var oldest = flyoverHost.firstElementChild
        if (!oldest) break
        oldest.classList.add('is-leaving')
        oldest.addEventListener('transitionend', function handleEnd() {
          oldest.removeEventListener('transitionend', handleEnd)
          if (oldest.parentNode) oldest.parentNode.removeChild(oldest)
        })
        // Hard fallback in case the transition is interrupted.
        setTimeout(function () {
          if (oldest.parentNode) oldest.parentNode.removeChild(oldest)
        }, 400)
        break
      }

      var card = document.createElement('div')
      card.className = 'chat-flyover' + (isOwn ? ' chat-flyover--own' : '') + (replay ? ' chat-flyover--replay' : '')

      var avatar = document.createElement('span')
      avatar.className = 'chat-flyover-avatar'
      avatar.textContent = (msg.name.charAt(0) || '?').toUpperCase()
      avatar.style.background = avatarColor(msg.name)
      card.appendChild(avatar)

      var body = document.createElement('div')
      body.className = 'chat-flyover-body'

      var who = document.createElement('div')
      who.className = 'chat-flyover-name'
      who.textContent = msg.name
      if (replay) {
        who.insertAdjacentHTML('afterbegin', icon('history') + ' ')
        who.title = T('room.replayedTitle')
      }
      body.appendChild(who)

      var text = document.createElement('div')
      text.className = 'chat-flyover-text'
      if (msg.audioUrl) {
        text.innerHTML = icon('mic') + ' ' + esc(T('app.voiceMessage'))
        body.appendChild(text)
        card.appendChild(body)
        flyoverHost.appendChild(card)
        requestAnimationFrame(function () { card.classList.add('is-visible') })
        setTimeout(function () {
          if (!card.parentNode) return
          card.classList.add('is-leaving')
          card.classList.remove('is-visible')
          setTimeout(function () { if (card.parentNode) card.parentNode.removeChild(card) }, 400)
        }, FLYOVER_LIFETIME)
        return
      }
      // Same linkify pass as the chat panel — escape, then upgrade URLs.
      var urlRe = /\bhttps?:\/\/[^\s<]+/g
      text.innerHTML = escapeHtml(msg.text).replace(urlRe, function (u) {
        return '<a class="chat-flyover-link" href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + '</a>'
      })
      body.appendChild(text)

      card.appendChild(body)
      flyoverHost.appendChild(card)

      // Trigger the slide-in transition on the next frame so the browser
      // sees the "from" state first.
      requestAnimationFrame(function () {
        card.classList.add('is-visible')
      })

      // Schedule the fade-out. After the transition finishes the node is
      // removed from the DOM so the overlay never piles up invisible.
      setTimeout(function () {
        if (!card.parentNode) return
        card.classList.add('is-leaving')
        card.classList.remove('is-visible')
        setTimeout(function () {
          if (card.parentNode) card.parentNode.removeChild(card)
        }, 400)
      }, FLYOVER_LIFETIME)
    }

    /**
     * Delivery mark beside our own messages, like the app: a clock while in
     * flight, a double check once the server echoed it back, or "Not sent ·
     * tap to retry" when it failed.
     */
    function setStatusMark(row, status) {
      if (!row) return
      row.classList.toggle('chat-msg--sending', status === 'sending')
      row.classList.toggle('chat-msg--failed', status === 'failed')
      var mark = row.querySelector('.chat-msg-status')
      if (!mark) return
      if (status === 'sending') {
        mark.innerHTML = icon('clock')
        mark.title = T('app.chatSending')
      } else if (status === 'failed') {
        mark.innerHTML = icon('alert') + ' ' + esc(T('app.chatRetry'))
        mark.title = T('app.retry')
      } else {
        mark.innerHTML = icon('check-check')
        mark.title = T('app.chatReceived')
      }
    }

    function renderMessage(msg) {
      if (chatEmpty) chatEmpty.hidden = true

      var ownName = getDisplayName()
      var isOwn = !!msg.mine || !!(ownName && ownName === msg.name)

      var groupKey = msg.name + '::' + (isOwn ? 'self' : 'other')
      var grouped = lastAuthorId === groupKey
      lastAuthorId = groupKey

      var row = document.createElement('div')
      row.className = 'chat-msg' + (isOwn ? ' chat-msg--own' : '') + (grouped ? ' chat-msg--grouped' : '')

      if (!grouped) {
        var avatar = document.createElement('span')
        avatar.className = 'chat-msg-avatar'
        avatar.textContent = (msg.name.charAt(0) || '?').toUpperCase()
        avatar.style.background = avatarColor(msg.name)
        row.appendChild(avatar)
      } else {
        var spacer = document.createElement('span')
        spacer.className = 'chat-msg-avatar chat-msg-avatar--spacer'
        row.appendChild(spacer)
      }

      var body = document.createElement('div')
      body.className = 'chat-msg-body'

      if (!grouped) {
        var head = document.createElement('div')
        head.className = 'chat-msg-head'
        var who = document.createElement('span')
        who.className = 'chat-msg-name'
        who.textContent = msg.name
        head.appendChild(who)
        var when = document.createElement('span')
        when.className = 'chat-msg-time'
        when.textContent = formatTs(msg.ts || Date.now())
        head.appendChild(when)
        body.appendChild(head)
      }

      // The message this one answers: press it to go to that message.
      if (msg.replyTo && msg.replyTo.id) {
        var quote = document.createElement('button')
        quote.type = 'button'
        quote.className = 'chat-msg-quote'
        quote.setAttribute('data-goto', msg.replyTo.id)
        quote.innerHTML =
          '<strong>' + escapeHtml(msg.replyTo.name || '') + '</strong>' +
          '<span>' + (msg.replyTo.voice ? icon('mic') + ' ' + esc(T('app.voiceMessage')) : escapeHtml(msg.replyTo.text || '')) + '</span>'
        body.appendChild(quote)
      }

      var text = document.createElement('div')
      text.className = 'chat-msg-text'
      if (msg.audioUrl) {
        text.appendChild(voiceBubble(msg))
      } else {
        // Linkify bare http(s) URLs; everything else is escaped.
        var urlRe = /\bhttps?:\/\/[^\s<]+/g
        var safe = escapeHtml(msg.text).replace(urlRe, function (u) {
          return '<a class="chat-msg-link" href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + '</a>'
        })
        // The people this message calls: their "@name" stands out.
        ;(msg.mentions || []).forEach(function (m) {
          var tag = escapeHtml('@' + m.name)
          safe = safe.split(tag).join('<span class="chat-mention">' + tag + '</span>')
        })
        text.innerHTML = safe
      }
      body.appendChild(text)

      var myId = Number(Room.userId) || 0
      if (
        !isOwn &&
        myId &&
        (msg.mentions || []).some(function (m) {
          return m.userId === myId
        })
      ) {
        row.classList.add('chat-msg--mentioned')
      }

      // Reply and copy, shown on hover / focus (always on a touch screen).
      row._msg = msg
      if (msg.id) row.setAttribute('data-id', msg.id)
      var actions = document.createElement('span')
      actions.className = 'chat-msg-actions'
      actions.innerHTML =
        '<button type="button" data-reply title="' + esc(T('app.chatReply')) + '" aria-label="' + esc(T('app.chatReply')) + '">' + icon('reply') + '</button>' +
        (msg.audioUrl
          ? ''
          : '<button type="button" data-copy title="' + esc(T('app.chatCopy')) + '" aria-label="' + esc(T('app.chatCopy')) + '">' + icon('copy') + '</button>') +
        // Someone else's message can be reported to the admin.
        (isOwn || msg.bot
          ? ''
          : '<button type="button" data-report title="' + esc(T('app.reportMessage')) + '" aria-label="' + esc(T('app.reportMessage')) + '">' + icon('alert') + '</button>')
      row.appendChild(actions)

      if (isOwn && !msg.audioUrl) {
        var mark = document.createElement('span')
        mark.className = 'chat-msg-status'
        body.appendChild(mark)
      }

      row.appendChild(body)
      chatMessages.appendChild(row)
      if (isOwn && !msg.audioUrl) setStatusMark(row, msg.status || 'sent')

      scrollToBottom(isOwn)

      if (!isOpen && !isOwn) {
        unread += 1
        updateUnreadBadge()
      }

      // Float the message over the player too — but skip when the chat
      // panel is already on screen (the message is already visible
      // there) or when this call is part of a history replay (old
      // messages shouldn't pop up again on every reconnect).
      if (!isOpen && !suppressFlyovers) {
        spawnFlyover(msg, isOwn)
      }
      return row
    }

    /** True while replaying history so flyovers don't fire for old messages. */
    var suppressFlyovers = false

    /* ---- Delivery tracking (like the app's chat panel) ---------------------
       A sent message shows at once as "sending"; the server echoes it back
       with our `clientId`, which confirms it in place. Not confirmed within
       12 s → "failed" (tap to retry). Still-pending messages are re-sent when
       the socket reconnects; the server drops duplicates by `clientId`. */

    var SEND_TIMEOUT_MS = 12000
    var chatSeq = 0
    /** clientId → { msg, row, timer } for our own unconfirmed messages. */
    var outbox = {}
    /** Server ids already shown, so a re-broadcast is never drawn twice. */
    var seenIds = {}

    function dispatchChat(entry) {
      entry.msg.status = 'sending'
      setStatusMark(entry.row, 'sending')
      var out = { text: entry.msg.text, clientId: entry.msg.clientId }
      if (entry.msg.replyTo) out.replyTo = entry.msg.replyTo.id
      if (entry.msg.mentions && entry.msg.mentions.length) {
        out.mentions = entry.msg.mentions.map(function (m) {
          return m.userId
        })
      }
      socket.emit('chat', out)
      clearTimeout(entry.timer)
      entry.timer = setTimeout(function () {
        entry.msg.status = 'failed'
        setStatusMark(entry.row, 'failed')
      }, SEND_TIMEOUT_MS)
    }

    function sendChat(text) {
      text = String(text || '').trim()
      if (!text) return
      // "@moby key" opens the window for the user's own key; it is not a chat message.
      if (window.ROOM_MOBY && /^@moby\s+(key|مفتاح)$/i.test(text)) return openMobyKey()
      var clientId = 'w' + Date.now().toString(36) + '-' + chatSeq++
      var msg = {
        id: clientId,
        clientId: clientId,
        name: Room.displayName(),
        text: text,
        ts: Date.now(),
        mine: true,
        status: 'sending',
      }
      if (replyingTo) {
        msg.replyTo = {
          id: replyingTo.id,
          name: replyingTo.name,
          text: String(replyingTo.text || '').slice(0, 140),
          voice: !!replyingTo.audioUrl,
        }
      }
      var called = mentionsIn(text)
      if (called.length) msg.mentions = called
      var answered = replyingTo
      // What was said last, read before this message joins the list.
      var before = answered ? null : lastSaid()
      setReply(null)
      var entry = { msg: msg, row: null, timer: null }
      outbox[clientId] = entry
      entry.row = renderMessage(msg)
      Room.emit('chat', msg)
      dispatchChat(entry)
      stopTyping()
      if (window.ROOM_MOBY && MOBY_CALL.test(text)) askMoby(text, entry, answered || before)
    }

    /* ---- @moby: the room assistant ------------------------------------- */

    var MOBY_CALL = /(^|\s)@moby(?![\w-])/i
    var MOBY_STRIP = /(^|\s)@moby(?![\w-])[\s,:،؟?!.-]*/gi
    // A question about what is on screen: only then the frame is sent too.
    var MOBY_VISUAL = new RegExp(
      "\\b(who('s| is) (this|that|he|she)|actor|actress|on (the )?screen|this scene|wearing|what is (this|that))\\b" +
        '|مين (ده|دي|دا|هذا|هذه|هاد)|من هذا|من هذه|الممثل|الممثلة|المشهد|على الشاشة|لابس',
      'i'
    )

    /** The last message someone said (not Moby, not a bare call to Moby). */
    function lastSaid() {
      var rows = chatMessages.querySelectorAll('.chat-msg[data-id]')
      for (var i = rows.length - 1; i >= 0; i--) {
        var m = rows[i]._msg
        if (!m || m.bot || !m.id) continue
        if (!m.audioUrl && !String(m.text || '').replace(MOBY_STRIP, ' ').trim()) continue
        return m
      }
      return null
    }

    /** The picture on screen as a small JPEG (base64), or '' when it cannot be read. */
    function mobyFrame() {
      try {
        if (!video || !video.videoWidth) return ''
        var w = Math.min(768, video.videoWidth)
        var c = document.createElement('canvas')
        c.width = w
        c.height = Math.round((w * video.videoHeight) / video.videoWidth)
        c.getContext('2d').drawImage(video, 0, 0, c.width, c.height)
        return c.toDataURL('image/jpeg', 0.8).split(',')[1] || ''
      } catch (e) {
        // A video from another site cannot be read by the page.
        return ''
      }
    }

    /**
     * Asks Moby what [text] asks. With only "@moby", the question is the
     * message it was called on ([about]: the one replied to, else the last one
     * said) — its recording, when that is a voice message.
     */
    function askMoby(text, entry, about) {
      var question = text.replace(MOBY_STRIP, ' ').replace(/\s+/g, ' ').trim()
      if (!question && !about) return
      var body = { question: question, aboutId: about && about.id ? about.id : '' }
      if (video && Room.duration() > 0) {
        var t = Room.currentTime()
        body.position = t
        body.duration = Room.duration()
        var at = t - subtitleOffset
        body.subtitles = subtitleCues
          .filter(function (c) { return c.start <= at && c.end >= at - 120 })
          .slice(-24)
          .map(function (c) { return String(c.text).replace(/<[^>]*>|\{[^}]*\}/g, ' ') })
        if (MOBY_VISUAL.test(question || (about && about.text) || '')) body.image = mobyFrame()
      }
      var own = mobyKey()
      if (own) body.prepare = true
      fetch('/api/rooms/' + encodeURIComponent(slug) + '/moby', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-WP-Web': '1', 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      })
        .then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b } }) })
        .then(function (r) {
          if (!r.ok || !r.body || !r.body.data) throw new Error((r.body && r.body.message) || 'moby_failed')
          // With the user's own key, the server only put the request together:
          // this browser sends it to Google, so the key never reaches the server.
          return own ? askGemini(own, r.body.data.model, r.body.data.body) : r.body.data.answer
        })
        .then(function (answer) {
          var out = { text: answer, bot: 'moby' }
          // The answer quotes the question, once the server knows it.
          if (entry.msg.status === 'sent') out.replyTo = entry.msg.id
          socket.emit('chat', out)
        })
        .catch(function (e) {
          var key = {
            moby_busy: 'app.mobyBusy',
            moby_limit: 'app.mobyLimit',
            moby_off: 'app.mobyOff',
            own_busy: 'app.mobyOwnBusy',
            own_key: 'app.mobyKeyBad',
          }[e.message] || 'app.mobyFailed'
          if (typeof showToast === 'function') showToast(T(key), 'error')
          // The shared key is used up (or off): offer the user's own free key.
          if (!own && (e.message === 'moby_limit' || e.message === 'moby_busy' || e.message === 'moby_off')) openMobyKey()
          if (e.message === 'own_key') openMobyKey()
        })
    }

    /* ---- Moby with the user's own free Gemini key ----------------------- */

    var MOBY_KEY = 'tc_moby_key'

    /** The key this browser keeps (never sent to the TeleCinema server), or ''. */
    function mobyKey() {
      try { return localStorage.getItem(MOBY_KEY) || '' } catch (e) { return '' }
    }

    /** One request to the Gemini API from this browser. Resolves with Moby's words. */
    function askGemini(key, model, request) {
      return fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
        method: 'POST',
        // The key goes in a header, never in the address.
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      }).then(function (r) {
        if (r.status === 429) throw new Error('own_busy')
        if (r.status === 401 || r.status === 403) throw new Error('own_key')
        // Google answers a wrong key with 400 "API_KEY_INVALID"; any other 400
        // is a request it could not take, not a bad key.
        if (r.status === 400) {
          return r.text().then(function (b) {
            throw new Error(/API_KEY_INVALID|API key not valid/.test(b) ? 'own_key' : 'moby_failed')
          })
        }
        if (!r.ok) throw new Error('moby_failed')
        return r.json().then(function (j) {
          var parts = (j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []
          var text = parts.map(function (p) { return typeof p.text === 'string' ? p.text : '' }).join('')
          text = text.replace(/<\/?(request|about|chat|subtitles)>/g, '').replace(/@/g, '').replace(/\s+/g, ' ').trim()
          if (!text) throw new Error('moby_failed')
          return text.length > 600 ? text.slice(0, 599) + '…' : text
        })
      })
    }

    var mobyKeySheet = document.getElementById('mobyKeySheet')

    function openMobyKey() {
      if (!mobyKeySheet || mobyKeySheet.open) return
      var has = !!mobyKey()
      document.getElementById('mobyKeyInput').value = ''
      document.getElementById('mobyKeyError').hidden = true
      document.getElementById('mobyKeySaved').hidden = !has
      document.getElementById('mobyKeyRemove').hidden = !has
      mobyKeySheet.showModal()
    }

    if (mobyKeySheet) {
      document.getElementById('mobyKeyCancel').addEventListener('click', function () { mobyKeySheet.close() })
      document.getElementById('mobyKeyRemove').addEventListener('click', function () {
        try { localStorage.removeItem(MOBY_KEY) } catch (e) {}
        mobyKeySheet.close()
        if (typeof showToast === 'function') showToast(T('app.mobyKeyRemoved'))
      })
      document.getElementById('mobyKeyForm').addEventListener('submit', function (e) {
        e.preventDefault()
        var key = document.getElementById('mobyKeyInput').value.trim()
        var error = document.getElementById('mobyKeyError')
        var save = document.getElementById('mobyKeySave')
        if (!key) return
        save.disabled = true
        error.hidden = true
        // One small call proves the key works before it is kept.
        askGemini(key, window.ROOM_MOBY_MODEL || 'gemini-3.8-flash', { contents: [{ role: 'user', parts: [{ text: 'Answer with the single word: OK' }] }] })
          .then(function () {
            try { localStorage.setItem(MOBY_KEY, key) } catch (err) {}
            mobyKeySheet.close()
            if (typeof showToast === 'function') showToast(T('app.mobyKeyWorks'))
          })
          .catch(function (err) {
            error.textContent = T(err.message === 'own_busy' ? 'app.mobyOwnBusy' : err.message === 'own_key' ? 'app.mobyKeyBad' : 'app.mobyFailed')
            error.hidden = false
          })
          .then(function () { save.disabled = false })
      })
    }

    // The Moby button writes "@moby " in the box; "@moby key" opens the key window.
    var chatMoby = document.getElementById('chatMoby')
    if (chatMoby) {
      chatMoby.addEventListener('click', function () {
        if (!MOBY_CALL.test(chatInput.value)) chatInput.value = '@moby ' + chatInput.value
        chatInput.focus()
        if (typeof refreshSendState === 'function') refreshSendState()
      })
    }

    Room.sendChat = sendChat
    /** Shows a chat card over the video (`replay` = from an earlier watch). */
    Room.spawnFlyover = spawnFlyover

    /* ---- Reply, copy, mentions ---------------------------------------------
       Reply: the bar above the box names the message being answered; the
       server makes the quote from its own copy of that message.
       Mention: "@" + a name of someone in the room. Typing "@" lists them. */

    var replyingTo = null
    var replyBar = document.createElement('div')
    replyBar.className = 'chat-reply-bar'
    replyBar.hidden = true
    chatForm.parentNode.insertBefore(replyBar, chatForm)
    var mentionPop = document.createElement('div')
    mentionPop.className = 'chat-mention-pop'
    mentionPop.hidden = true
    chatForm.parentNode.insertBefore(mentionPop, chatForm)

    function setReply(msg) {
      replyingTo = msg
      replyBar.hidden = !msg
      if (!msg) return
      replyBar.innerHTML =
        '<span class="chat-reply-bar-text"><strong>' + esc(T('app.chatReplyingTo', { name: msg.name })) + '</strong>' +
        '<span>' + (msg.audioUrl ? esc(T('app.voiceMessage')) : escapeHtml(msg.text || '')) + '</span></span>' +
        '<button type="button" data-cancel-reply title="' + esc(T('app.chatCancelReply')) + '" aria-label="' + esc(T('app.chatCancelReply')) + '">' + icon('x') + '</button>'
      chatInput.focus()
    }
    replyBar.addEventListener('click', function (e) {
      if (e.target.closest('[data-cancel-reply]')) setReply(null)
    })

    /** The signed-in people in the room, except me, by longest name first. */
    function mentionable() {
      var myId = Number(Room.userId) || 0
      var seen = {}
      return (currentUsers || [])
        .filter(function (u) {
          if (typeof u.userId !== 'number' || u.userId === myId || !u.name || seen[u.userId]) return false
          seen[u.userId] = true
          return true
        })
        .sort(function (a, b) {
          return b.name.length - a.name.length
        })
    }

    /** The people [text] calls with "@name". */
    function mentionsIn(text) {
      var rest = text
      return mentionable()
        .filter(function (u) {
          var tag = '@' + u.name
          if (rest.indexOf(tag) === -1) return false
          // A longer name was matched first: "@Sam Lee" is not also "@Sam".
          rest = rest.split(tag).join(' ')
          return true
        })
        .map(function (u) {
          return { userId: u.userId, name: u.name }
        })
    }

    /** The "@word" being typed just before the caret, or null. */
    function mentionQuery() {
      var upTo = chatInput.value.slice(0, chatInput.selectionStart || 0)
      var m = /(^|\s)@([^\s@]*)$/.exec(upTo)
      return m ? { word: m[2], start: upTo.length - m[2].length - 1 } : null
    }

    function refreshMentionPop() {
      var q = mentionQuery()
      var people = q
        ? mentionable().filter(function (u) {
            return u.name.toLowerCase().indexOf(q.word.toLowerCase()) === 0
          })
        : []
      mentionPop.hidden = people.length === 0
      if (!people.length) return
      mentionPop.innerHTML = people
        .slice(0, 6)
        .map(function (u, i) {
          return '<button type="button" class="' + (i === 0 ? 'is-first' : '') + '" data-mention="' + esc(u.name) + '">@' + escapeHtml(u.name) + '</button>'
        })
        .join('')
    }

    function pickMention(name) {
      var q = mentionQuery()
      if (!q) return
      var caret = chatInput.selectionStart || 0
      var before = chatInput.value.slice(0, q.start)
      var after = chatInput.value.slice(caret)
      chatInput.value = before + '@' + name + ' ' + after
      var at = (before + '@' + name + ' ').length
      chatInput.setSelectionRange(at, at)
      mentionPop.hidden = true
      chatInput.focus()
      chatInput.dispatchEvent(new Event('input'))
    }
    mentionPop.addEventListener('mousedown', function (e) {
      // mousedown, not click: the box must keep its caret.
      var b = e.target.closest('[data-mention]')
      if (!b) return
      e.preventDefault()
      pickMention(b.getAttribute('data-mention'))
    })
    chatInput.addEventListener('input', refreshMentionPop)
    chatInput.addEventListener('click', refreshMentionPop)
    chatInput.addEventListener('blur', function () {
      setTimeout(function () {
        mentionPop.hidden = true
      }, 150)
    })
    chatInput.addEventListener('keydown', function (e) {
      // Tab (or Enter while the list is open) takes the first name.
      if (mentionPop.hidden || (e.key !== 'Tab' && e.key !== 'Enter')) {
        if (e.key === 'Escape' && replyingTo) {
          e.stopPropagation()
          setReply(null)
        }
        return
      }
      var first = mentionPop.querySelector('[data-mention]')
      if (!first) return
      e.preventDefault()
      pickMention(first.getAttribute('data-mention'))
    })

    function copyText(text) {
      var done = function () {
        if (typeof showToast === 'function') showToast(T('app.chatCopied'))
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () {})
        return
      }
      // Older browsers, and pages that are not https.
      var ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      try {
        if (document.execCommand('copy')) done()
      } catch (err) {}
      document.body.removeChild(ta)
    }

    /* ---- report a message or the room to the admin ---------------------- */

    var reportSheet = document.getElementById('reportSheet')
    var reportAbout = null

    /** Opens the report window for [msg], or for the room itself without one. */
    function openReport(msg) {
      if (!reportSheet) return
      reportAbout = msg || null
      document.getElementById('reportTitle').textContent = T(msg ? 'app.reportMessage' : 'app.reportRoom')
      var quote = document.getElementById('reportQuote')
      quote.hidden = !msg
      quote.textContent = msg ? msg.name + ': ' + (msg.audioUrl ? T('app.voiceMessage') : msg.text) : ''
      document.getElementById('reportReason').value = ''
      reportSheet.showModal()
    }

    if (reportSheet) {
      document.getElementById('reportCancel').addEventListener('click', function () { reportSheet.close() })
      document.getElementById('reportForm').addEventListener('submit', function (e) {
        e.preventDefault()
        var send = document.getElementById('reportSend')
        send.disabled = true
        fetch('/api/rooms/' + encodeURIComponent(slug) + '/report', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'X-WP-Web': '1', 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            messageId: reportAbout ? reportAbout.id : '',
            reason: document.getElementById('reportReason').value,
          }),
        })
          .then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b } }) })
          .then(function (r) {
            if (!r.ok) throw new Error((r.body && r.body.message) || '')
            reportSheet.close()
            if (typeof showToast === 'function') showToast(T('app.reportSent'))
          })
          .catch(function (err) {
            var key = err.message === 'report_limit' ? 'app.reportLimit' : 'app.reportFailed'
            if (typeof showToast === 'function') showToast(T(key), 'error')
          })
          .then(function () { send.disabled = false })
      })
      var reportRoomBtn = document.getElementById('reportRoomBtn')
      if (reportRoomBtn) reportRoomBtn.addEventListener('click', function () { openReport(null) })
    }

    chatMessages.addEventListener('click', function (e) {
      var t
      if ((t = e.target.closest('[data-reply]'))) {
        var row = t.closest('.chat-msg')
        // Only a message the server has: an unsent one has no id to answer.
        if (row && row._msg && row.getAttribute('data-id') && !row.classList.contains('chat-msg--sending')) setReply(row._msg)
      } else if ((t = e.target.closest('[data-copy]'))) {
        var r = t.closest('.chat-msg')
        if (r && r._msg) copyText(r._msg.text || '')
      } else if ((t = e.target.closest('[data-report]'))) {
        var rr = t.closest('.chat-msg')
        if (rr && rr._msg && rr.getAttribute('data-id')) openReport(rr._msg)
      } else if ((t = e.target.closest('[data-goto]'))) {
        var id = t.getAttribute('data-goto')
        var rows = chatMessages.querySelectorAll('.chat-msg')
        for (var i = 0; i < rows.length; i++) {
          if (rows[i].getAttribute('data-id') !== id) continue
          rows[i].scrollIntoView({ block: 'center', behavior: 'smooth' })
          rows[i].classList.add('chat-msg--flash')
          ;(function (el) {
            setTimeout(function () {
              el.classList.remove('chat-msg--flash')
            }, 1200)
          })(rows[i])
          break
        }
      }
    })

    /** Tap a failed bubble to send it again. */
    chatMessages.addEventListener('click', function (e) {
      if (e.target.closest('.chat-msg-actions, .chat-msg-quote')) return
      var row = e.target.closest('.chat-msg--failed')
      if (!row) return
      for (var id in outbox) {
        if (outbox[id].row === row) return dispatchChat(outbox[id])
      }
    })

    /**
     * Re-send everything still unconfirmed once (re)joined. The backlog
     * (`chat_history`) is the server's answer to join_room, so the socket is
     * in the room by then — a send emitted earlier would be dropped.
     */
    function flushOutbox() {
      for (var id in outbox) dispatchChat(outbox[id])
    }

    /** A delivered message from the server (possibly our own echo). */
    function onChat(m) {
      if (!m) return
      var entry = m.clientId ? outbox[m.clientId] : null
      if (entry) {
        clearTimeout(entry.timer)
        delete outbox[m.clientId]
        entry.msg.status = 'sent'
        entry.msg.id = m.id
        seenIds[m.id] = true
        setStatusMark(entry.row, 'sent')
        // Now it can be answered: it has the server's id.
        if (entry.row) entry.row.setAttribute('data-id', m.id)
        return
      }
      if (m.id && seenIds[m.id]) return
      if (m.id) seenIds[m.id] = true
      renderMessage(m)
      Room.emit('chat', m)
    }

    /** Bulk renderer — used on `chat_history` after (re)joining. */
    function renderHistory(messages) {
      chatMessages.innerHTML = ''
      if (chatEmpty) {
        chatEmpty.hidden = messages.length > 0
        if (messages.length === 0) chatMessages.appendChild(chatEmpty)
      }
      lastAuthorId = null
      seenIds = {}
      suppressFlyovers = true
      try {
        messages.forEach(function (m) {
          if (m.id) seenIds[m.id] = true
          // The backlog confirms anything of ours it already holds.
          if (m.clientId && outbox[m.clientId]) {
            clearTimeout(outbox[m.clientId].timer)
            delete outbox[m.clientId]
            m.mine = true
          }
          renderMessage(m)
        })
        // Keep our own still-unsent messages the backlog lacks.
        for (var id in outbox) {
          var entry = outbox[id]
          entry.row = renderMessage(entry.msg)
          setStatusMark(entry.row, entry.msg.status)
        }
      } finally {
        suppressFlyovers = false
      }
      // History never counts as unread.
      unread = 0
      updateUnreadBadge()
      scrollToBottom(true)
    }

    /* ---- "X is writing…" -------------------------------------------------- */

    var chatTyping = document.getElementById('chatTyping')
    var TYPING_TTL_MS = 5000
    var typers = {} // socket id → { name, timer }
    function renderTyping() {
      if (!chatTyping) return
      var names = []
      for (var id in typers) if (typers[id].name) names.push(typers[id].name)
      chatTyping.hidden = names.length === 0
      chatTyping.textContent = names.length ? names.join(', ') + ' ' + T('app.writing') : ''
    }
    socket.on('typing', function (e) {
      if (!e || typeof e.id !== 'string') return
      if (typers[e.id]) clearTimeout(typers[e.id].timer)
      delete typers[e.id]
      if (e.typing && String(e.name || '').trim()) {
        typers[e.id] = {
          name: e.name,
          timer: setTimeout(function () {
            delete typers[e.id]
            renderTyping()
          }, TYPING_TTL_MS),
        }
      }
      renderTyping()
    })

    // Our own typing signal: refreshed at most every 2 s, cleared after 3 s idle.
    var selfTyping = false
    var selfTypingAt = 0
    var selfTypingIdle = null
    function notifyTyping() {
      if (!chatInput.value.trim()) return stopTyping()
      var now = Date.now()
      if (!selfTyping || now - selfTypingAt > 2000) {
        selfTyping = true
        selfTypingAt = now
        socket.emit('typing', { typing: true })
      }
      clearTimeout(selfTypingIdle)
      selfTypingIdle = setTimeout(stopTyping, 3000)
    }
    function stopTyping() {
      clearTimeout(selfTypingIdle)
      if (!selfTyping) return
      selfTyping = false
      socket.emit('typing', { typing: false })
    }
    chatInput.addEventListener('input', notifyTyping)
    chatInput.addEventListener('blur', stopTyping)

    /* ---- Voice messages: play one clip at a time, record and send ---- */

    var playingVoice = null
    function fmtDur(ms) {
      var s = Math.max(0, Math.round((ms || 0) / 1000))
      return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
    }
    function voiceBubble(msg) {
      var wrap = document.createElement('div')
      wrap.className = 'chat-voice'
      var btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'chat-voice-play'
      btn.innerHTML = icon('play')
      btn.setAttribute('aria-label', T('room.playVoice'))
      btn.title = T('room.playVoice')
      var bar = document.createElement('div')
      bar.className = 'chat-voice-bar'
      var fill = document.createElement('div')
      fill.className = 'chat-voice-fill'
      bar.appendChild(fill)
      var time = document.createElement('span')
      time.className = 'chat-voice-time'
      time.textContent = msg.durationMs ? fmtDur(msg.durationMs) : '0:00'
      wrap.appendChild(btn)
      wrap.appendChild(bar)
      wrap.appendChild(time)

      var audio = null
      function stop() {
        if (audio) audio.pause()
        btn.innerHTML = icon('play')
        fill.style.width = '0'
        if (playingVoice === stop) playingVoice = null
      }
      btn.addEventListener('click', function () {
        if (audio && !audio.paused) return stop()
        if (playingVoice) playingVoice()
        if (!audio) {
          audio = new Audio('/voice/' + encodeURIComponent(msg.audioUrl))
          audio.addEventListener('timeupdate', function () {
            if (audio.duration) fill.style.width = (100 * audio.currentTime / audio.duration) + '%'
            time.textContent = fmtDur(audio.currentTime * 1000)
          })
          audio.addEventListener('ended', stop)
          audio.addEventListener('error', function () {
            stop()
            if (window.showToast) showToast(T('room.voiceCantPlay'), 'error')
          })
        }
        playingVoice = stop
        btn.innerHTML = icon('pause')
        var a = audio.play()
        if (a && a.catch) a.catch(stop)
      })
      return wrap
    }

    var recBtn = document.getElementById('chatRec')
    var recBar = document.getElementById('chatRecording')
    var recTime = document.getElementById('chatRecTime')
    var recCancel = document.getElementById('chatRecCancel')
    var recSend = document.getElementById('chatRecSend')
    var REC_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']
    var recType = ''
    if (window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      for (var ri = 0; ri < REC_TYPES.length; ri++) {
        if (MediaRecorder.isTypeSupported(REC_TYPES[ri])) { recType = REC_TYPES[ri]; break }
      }
    }
    var recorder2 = null, recStream = null, recParts = [], recStart = 0, recTimer = null, recSendIt = false
    var REC_MAX_MS = 120000

    function recReset() {
      clearInterval(recTimer)
      if (recStream) recStream.getTracks().forEach(function (t) { t.stop() })
      recStream = null
      recorder2 = null
      recParts = []
      if (recBar) recBar.hidden = true
      if (chatForm) chatForm.hidden = false
    }

    function uploadVoice(blob, durationMs) {
      var ext = /mp4/.test(blob.type) ? 'm4a' : 'webm'
      var name = ''
      name = getDisplayName() || ''
      var fd = new FormData()
      fd.append('voice', blob, 'voice.' + ext)
      var qs = '?durationMs=' + Math.round(durationMs) +
        '&clientId=' + encodeURIComponent('web-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)) +
        '&name=' + encodeURIComponent(name)
      fetch('/api/rooms/' + encodeURIComponent(slug) + '/voice' + qs, {
        method: 'POST',
        body: fd,
        credentials: 'same-origin',
        headers: { 'X-WP-Web': '1' },
      })
        .then(function (r) {
          if (!r.ok) throw new Error('upload')
        })
        .catch(function () {
          if (window.showToast) showToast(T('room.voiceSendFailed'), 'error')
        })
    }

    if (recBtn) {
      if (!recType) {
        recBtn.disabled = true
        recBtn.title = T('room.voiceMsgUnsupported')
      }
      recBtn.addEventListener('click', function () {
        if (recorder2 || !recType) return
        navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
          .then(function (stream) {
            recStream = stream
            recParts = []
            recorder2 = new MediaRecorder(stream, { mimeType: recType })
            recorder2.ondataavailable = function (ev) { if (ev.data && ev.data.size) recParts.push(ev.data) }
            recorder2.onstop = function () {
              var ms = Date.now() - recStart
              var blob = new Blob(recParts, { type: recType.split(';')[0] })
              var send = recSendIt
              recReset()
              if (send && blob.size > 0 && ms > 400) uploadVoice(blob, ms)
            }
            recStart = Date.now()
            recorder2.start()
            chatForm.hidden = true
            recBar.hidden = false
            recTime.textContent = '0:00'
            recTimer = setInterval(function () {
              var ms = Date.now() - recStart
              recTime.textContent = fmtDur(ms)
              if (ms >= REC_MAX_MS) { recSendIt = true; recorder2.stop() }
            }, 250)
          })
          .catch(function () {
            if (window.showToast) showToast(T('app.voiceMicPermission'), 'error')
          })
      })
      recCancel.addEventListener('click', function () {
        recSendIt = false
        if (recorder2) recorder2.stop()
        else recReset()
      })
      recSend.addEventListener('click', function () {
        recSendIt = true
        if (recorder2) recorder2.stop()
      })
    }

    socket.on('chat', onChat)
    socket.on('chat_history', function (data) {
      if (data && Array.isArray(data.messages)) renderHistory(data.messages)
      flushOutbox()
    })
    socket.on('chat_throttled', function (data) {
      var entry = data && data.clientId ? outbox[data.clientId] : null
      if (entry) {
        clearTimeout(entry.timer)
        entry.msg.status = 'failed'
        setStatusMark(entry.row, 'failed')
      }
      if (typeof showToast === 'function') showToast(T('app.chatThrottled'), 'error')
    })

    chatForm.addEventListener('submit', function (e) {
      e.preventDefault()
      var text = chatInput.value.trim()
      // Enter on an empty box closes the chat (Enter opened it).
      if (!text) {
        chatInput.blur()
        closeChat()
        return
      }
      sendChat(text)
      chatInput.value = ''
      refreshSendState()
    })

    // Light input affordance: enable/disable send based on emptiness.
    function refreshSendState() {
      if (chatSend) chatSend.disabled = chatInput.value.trim().length === 0
    }
    chatInput.addEventListener('input', refreshSendState)
    refreshSendState()

    // Enter (outside any input/modal) opens the chat box and focuses it;
    // typing then Enter sends through the form submit above.
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
      var t = e.target
      if (t && t.matches && t.matches('input, textarea, select, [contenteditable="true"]')) return
      // A focused button or link owns Enter (it activates that control).
      if (t && t.closest && t.closest('button, a[href], summary, [role="button"]')) return
      if (t && t.closest && t.closest('.modal, .join-overlay, #joinOverlay')) return
      e.preventDefault()
      if (isOpen) chatInput.focus()
      else openChat()
    })

    // Esc closes the chat (unless a dialog or modal is open — Esc is theirs).
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !isOpen || e.isComposing) return
      if (document.querySelector('dialog[open], .modal[aria-hidden="false"], .modal.is-open')) return
      chatInput.blur()
      closeChat()
    })
  }

  /* ------------------------------------------------------------------------
     Shift+1..9 — room actions, in the order of the bottom-left buttons.
     Only while the chat panel is closed and nobody is typing.
     ------------------------------------------------------------------------ */

  var SHIFT_ACTIONS = {
    Digit1: function (e) {
      if (e && e.repeat) return // a held key would toggle the mic on and off
      var mic = document.getElementById('micBtn')
      if (mic) mic.dispatchEvent(new Event('wp-mic-toggle'))
    },
    Digit2: 'subtitleBtn',
    Digit3: 'subtitleSettingsBtn',
    Digit4: ['speedBtn', 'sourceBtn'],
    Digit5: 'drawToggle',
    Digit6: ['pipBtn', 'resyncBtn'],
    Digit7: 'syncOffsetBtn',
    Digit8: 'fullscreen',
    Digit9: 'shareBtn',
  }

  document.addEventListener('keydown', function (e) {
    if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
    // Layouts that type digits WITH Shift (AZERTY): that key is a reaction
    // number, not a Shift action.
    if (/^[0-9]$/.test(e.key)) return
    var action = SHIFT_ACTIONS[e.code]
    if (!action) return
    var t = e.target
    if (t && t.matches && t.matches('input, textarea, select, [contenteditable="true"]')) return
    var chat = document.getElementById('chatPanel')
    if (chat && chat.classList.contains('is-open')) return
    if (document.querySelector('.modal[aria-hidden="false"], .modal.is-open')) return
    e.preventDefault()
    if (typeof action === 'function') return action(e)
    var ids = Array.isArray(action) ? action : [action]
    for (var i = 0; i < ids.length; i++) {
      var btn = document.getElementById(ids[i])
      if (btn) {
        btn.click()
        return
      }
    }
  })

  /* ------------------------------------------------------------------------
     Keyboard shortcut: C toggles chat. Wired here so it sees the freshly
     created chat panel — keep the keydown handler above untouched.
     ------------------------------------------------------------------------ */

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'c' && e.key !== 'C') return
    if (e.target && e.target.matches && e.target.matches('input, textarea, select')) return
    var chatToggle = document.getElementById('chatToggle')
    if (chatToggle) {
      e.preventDefault()
      chatToggle.click()
    }
  })

  /* ------------------------------------------------------------------------
     Mobile hamburger menu — collapses the topbar action buttons (Share,
     Edit, Delete) into a dropdown at narrow widths. The CSS hides the
     dropdown until `.is-open` is toggled on by this handler.
     ------------------------------------------------------------------------ */

  ;(function () {
    var menuToggle = document.getElementById('topbarMenuToggle')
    var menuItems = document.getElementById('topbarActions')
    if (!menuToggle || !menuItems) return

    function setOpen(open) {
      menuItems.classList.toggle('is-open', open)
      menuToggle.classList.toggle('is-open', open)
      menuToggle.setAttribute('aria-expanded', open ? 'true' : 'false')
    }

    menuToggle.addEventListener('click', function (e) {
      e.stopPropagation()
      setOpen(!menuItems.classList.contains('is-open'))
    })

    // Clicking any action in the menu fires its existing handler, then
    // closes the dropdown so the user is returned to a normal layout.
    menuItems.addEventListener('click', function (e) {
      if (e.target.closest('button')) {
        // Defer close so the action's own click handler runs first
        // before the dropdown collapses (and possibly unmounts a button).
        setTimeout(function () { setOpen(false) }, 0)
      }
    })

    // Dismiss when clicking elsewhere on the page or pressing Escape.
    document.addEventListener('click', function (e) {
      if (!menuItems.classList.contains('is-open')) return
      if (menuToggle.contains(e.target) || menuItems.contains(e.target)) return
      setOpen(false)
    })

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && menuItems.classList.contains('is-open')) {
        setOpen(false)
      }
    })
  })()

  /* ------------------------------------------------------------------------
     Members' privileges, room settings (privileges + watch time), the
     scheduled time with "who's coming", the ready check, and "continue
     where the group stopped". Things over the video live inside the player
     so they show in fullscreen too.
     ------------------------------------------------------------------------ */

  var myUserId = Number(window.USER_ID) || 0

  function avatarHtml(name, url) {
    if (url) return '<img class="avatar" src="' + esc(url) + '" alt="" title="' + esc(name) + '" referrerpolicy="no-referrer" />'
    return (
      '<span class="avatar" title="' + esc(name) + '" style="background:' + avatarColor(String(name || '')) + ';color:#fff">' +
      esc((String(name || '?').charAt(0) || '?').toUpperCase()) + '</span>'
    )
  }

  /** A short pill over the video (the "X joined" host). */
  function playerNotice(iconName, text, ms) {
    if (!noticeHost) return
    var pill = document.createElement('div')
    pill.className = 'presence-notice presence-notice--info'
    pill.insertAdjacentHTML('beforeend', icon(iconName))
    var label = document.createElement('span')
    label.textContent = text
    pill.appendChild(label)
    noticeHost.appendChild(pill)
    while (noticeHost.children.length > 3) noticeHost.removeChild(noticeHost.firstChild)
    setTimeout(function () {
      pill.classList.add('is-leaving')
      setTimeout(function () { pill.remove() }, 500)
    }, ms || 3000)
  }

  function settingsErrorText(err) {
    var code = err && err.message
    if (code === 'not_room_manager') return T('room.notRoomManagerSettings')
    if (code === 'time_out_of_range') return T('room.timeOutOfRange')
    if (code === 'invalid_time') return T('room.invalidTime')
    return errText(err)
  }

  /* ---- Privileges -----------------------------------------------------------
     `room_host` names the host (the room creator, who can do everything) and
     what every other member may do: `control` (playback, episodes, ready
     check), `add` (videos / episodes), `edit` (rename / delete them),
     `subtitles` (the room's general subtitle) and `delete` (the whole room). Without `control` the playback
     controls are dimmed; pressing one explains why. */

  var ROOM_ACTIONS = ['control', 'add', 'edit', 'subtitles', 'delete', 'transfer']
  var hostOnly = false
  var hostIds = []
  // Until the first `room_host`: the server's defaults (playback for everyone).
  var myActions = { control: true, add: false, edit: false, subtitles: true, delete: false, transfer: false }
  var hostLocked = false
  var HOST_TARGETS = '#playPause, #back10, #fwd10, #speedBtn, #sourceBtn, #resyncBtn, .controls-row--seek'
  var deniedAt = 0

  function hostDenied() {
    if (Date.now() - deniedAt < 3000) return
    deniedAt = Date.now()
    playerNotice('lock', T('room.hostOnlyDenied'))
  }

  /** A room action this viewer is not allowed to do (once per 3 s). */
  function permissionDenied() {
    if (Date.now() - deniedAt < 3000) return
    deniedAt = Date.now()
    playerNotice('lock', T('app.noPermission'))
  }

  function isManager() {
    return !!myUserId && !!hostIds && hostIds.indexOf(myUserId) >= 0
  }

  /** Whether this viewer may do `action` (one of ROOM_ACTIONS). The host may do everything. */
  function canDo(action) {
    if (isManager() || (myUserId && window.ROOM_CREATED_BY === myUserId)) return true
    return !!(myActions && myActions[action])
  }

  /** My privileges from a `room_host` payload: mine if set, else the "All members" ones. */
  function readMyActions(data) {
    var perms = data && data.permissions
    // An older server without privileges: only the host-only switch.
    if (!perms || !perms.all) return { control: !hostOnly, add: false, edit: false, subtitles: true, delete: false, transfer: false }
    var own = myUserId && perms.users ? perms.users[String(myUserId)] : null
    var set = own || perms.all
    var out = {}
    ROOM_ACTIONS.forEach(function (a) {
      out[a] = !!set[a]
    })
    return out
  }

  function applyHost() {
    hostLocked = !canDo('control')
    player.classList.toggle('is-host-locked', hostLocked)
    document.querySelectorAll(HOST_TARGETS).forEach(function (el) {
      if (hostLocked) {
        if (!el.hasAttribute('data-host-title')) el.setAttribute('data-host-title', el.getAttribute('title') || '')
        el.setAttribute('title', T('room.hostOnlyDenied'))
        el.setAttribute('aria-disabled', 'true')
      } else if (el.hasAttribute('data-host-title')) {
        var old = el.getAttribute('data-host-title')
        if (old) el.setAttribute('title', old)
        else el.removeAttribute('title')
        el.removeAttribute('data-host-title')
        el.removeAttribute('aria-disabled')
      }
    })
    if (seek) seek.disabled = hostLocked
    if (settingsBtn) settingsBtn.hidden = !isManager()
    if (hostLocked) hideResume()
    var deleteVideoBtn = document.getElementById('deleteVideoBtn')
    if (deleteVideoBtn) deleteVideoBtn.hidden = !canDo('edit')
    renderDeleteBtn()
    // Empty room: the "Add video" button, or the waiting text for the rest.
    var addVideoBtn = document.getElementById('addVideoBtn')
    var emptyWaiting = document.getElementById('emptyWaiting')
    if (addVideoBtn) addVideoBtn.hidden = !canDo('add')
    if (emptyWaiting) emptyWaiting.hidden = canDo('add')
    renderEpisodeControls()
    renderSubtitleScope()
  }

  // Swallow presses on the playback controls before their own handlers
  // (keyboard shortcuts reach them through .click(), so they stop here too).
  ;['pointerdown', 'mousedown', 'touchstart', 'click', 'input', 'change'].forEach(function (type) {
    player.addEventListener(
      type,
      function (e) {
        if (!hostLocked) return
        var t = e.target
        if (t && t.closest && t.closest(HOST_TARGETS)) {
          e.stopPropagation()
          e.preventDefault()
          if (type === 'click' || type === 'touchstart') hostDenied()
        }
      },
      true
    )
  })

  socket.on('room_host', function (data) {
    if (!data) return
    hostOnly = !!data.hostOnly
    hostIds = (Array.isArray(data.hostUserIds) ? data.hostUserIds : []).map(Number)
    myActions = readMyActions(data)
    applyHost()
  })
  // The server put our player back (sent with a `sync`). Only explain it when
  // this viewer just did something: a slow seek can echo without any input.
  var lastLocalInput = 0
  ;['pointerdown', 'keydown'].forEach(function (type) {
    document.addEventListener(type, function () { lastLocalInput = Date.now() }, true)
  })
  socket.on('control_denied', function (data) {
    if (Date.now() - lastLocalInput >= 2000) return
    if (data && data.reason === 'no_permission') permissionDenied()
    else hostDenied()
  })
  Room.isHostLocked = function () {
    return hostLocked
  }
  /** Whether this viewer may do a room action (one of ROOM_ACTIONS). */
  Room.canDo = canDo

  /* ---- Volume sheet (everyone): video and voice, kept on this device ----- */

  var volumeBtn = document.getElementById('volumeBtn')
  var volumeSheet = document.getElementById('volumeSheet')
  if (volumeBtn && volumeSheet) {
    var videoRange = document.getElementById('videoVolumeRange')
    var voiceRange = document.getElementById('voiceVolumeRange')
    var videoOut = document.getElementById('videoVolumeValue')
    var voiceOutLabel = document.getElementById('voiceVolumeValue')
    var showVolumes = function () {
      videoRange.value = String(Math.round(videoVolume * 100))
      voiceRange.value = String(Math.round(voiceVolume * 100))
      videoOut.textContent = videoRange.value + '%'
      voiceOutLabel.textContent = voiceRange.value + '%'
    }
    videoRange.addEventListener('input', function () {
      setVideoVolume(Number(videoRange.value) / 100)
      videoOut.textContent = videoRange.value + '%'
    })
    voiceRange.addEventListener('input', function () {
      setVoiceVolume(Number(voiceRange.value) / 100)
      voiceOutLabel.textContent = voiceRange.value + '%'
    })
    volumeBtn.addEventListener('click', function () {
      showVolumes()
      volumeSheet.showModal()
    })
    volumeSheet.querySelector('[data-close]').addEventListener('click', function () {
      volumeSheet.close()
    })
  }

  /* ---- Room settings sheet (managers) ------------------------------------ */

  var settingsBtn = document.getElementById('roomSettingsBtn')
  var settingsSheet = document.getElementById('roomSettingsSheet')
  var startsInput = document.getElementById('startsAtInput')
  var startsSave = document.getElementById('startsAtSave')
  var startsClear = document.getElementById('startsAtClear')
  var settingsError = document.getElementById('roomSettingsError')

  /** `yyyy-MM-ddTHH:mm` in local time, for <input type="datetime-local">. */
  function localInputValue(d) {
    function p(n) {
      return (n < 10 ? '0' : '') + n
    }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes())
  }

  function saveSettings(body, btn) {
    if (settingsError) settingsError.hidden = true
    if (btn) btn.disabled = true
    return api('PATCH', '/api/rooms/' + encodeURIComponent(slug) + '/settings', body)
      .then(function (d) {
        if (d && 'startsAt' in d) setStartsAt(d.startsAt)
        return d
      })
      .catch(function (err) {
        if (settingsError) {
          settingsError.textContent = settingsErrorText(err)
          settingsError.hidden = false
        }
        throw err
      })
      .finally(function () {
        if (btn) btn.disabled = false
      })
  }

  if (settingsBtn && settingsSheet) {
    settingsBtn.addEventListener('click', function () {
      if (settingsError) settingsError.hidden = true
      if (startsInput) {
        startsInput.value = isUpcoming() ? localInputValue(new Date(startsAt)) : ''
        startsInput.min = localInputValue(new Date())
      }
      if (startsClear) startsClear.disabled = !isUpcoming()
      openSheet(settingsSheet)
    })
  }

  /* ---- Privileges sheet (the room creator) ----------------------------------
     A table: "All members" first, then each member of the room's group, with
     one switch per action. A switch in "All members" sets that column for
     every member too (they follow "All members"). Save → PUT; the server
     drops members equal to "All members" and tells the room (`room_host`). */

  var privilegesBtn = document.getElementById('privilegesBtn')
  var privilegesSheet = document.getElementById('privilegesSheet')
  var privilegesBody = document.getElementById('privilegesBody')
  var privilegesError = document.getElementById('privilegesError')
  var privilegesSave = document.getElementById('privilegesSave')
  var permAll = null
  var permMembers = []
  var PERM_LABELS = { control: 'room.permControl', add: 'room.permAdd', edit: 'room.permEdit', subtitles: 'room.permSubtitles', delete: 'room.permDelete', transfer: 'room.permTransfer' }

  function permCopy(set) {
    var out = {}
    ROOM_ACTIONS.forEach(function (a) {
      out[a] = !!(set && set[a])
    })
    return out
  }

  function permSwitch(row, action, on) {
    return (
      '<td><button class="switch" type="button" role="switch" aria-checked="' + (on ? 'true' : 'false') + '"' +
      ' data-perm-row="' + row + '" data-perm-action="' + action + '"' +
      ' aria-label="' + esc(T(PERM_LABELS[action])) + '"></button></td>'
    )
  }

  function renderPrivileges() {
    if (!privilegesBody) return
    if (!permAll) {
      privilegesBody.innerHTML = '<tr><td colspan="6" class="muted">' + esc(T('common.loading')) + '</td></tr>'
      return
    }
    var rows =
      '<tr class="perm-all"><th scope="row">' + esc(T('room.permAllMembers')) + '</th>' +
      ROOM_ACTIONS.map(function (a) { return permSwitch('all', a, permAll[a]) }).join('') +
      '</tr>'
    permMembers.forEach(function (m) {
      rows +=
        '<tr><th scope="row"><span class="perm-member">' + avatarHtml(m.name, m.avatarUrl) +
        '<span class="perm-name" dir="auto">' + esc(m.name) + '</span></span></th>' +
        ROOM_ACTIONS.map(function (a) { return permSwitch(String(m.id), a, m.permissions[a]) }).join('') +
        '</tr>'
    })
    privilegesBody.innerHTML = rows
  }

  function setPrivileges(d) {
    permAll = permCopy(d && d.all)
    permMembers = (d && Array.isArray(d.members) ? d.members : []).map(function (m) {
      return { id: m.id, name: m.name || '', avatarUrl: m.avatarUrl || '', permissions: permCopy(m.permissions) }
    })
    renderPrivileges()
  }

  function showPrivilegesError(err) {
    if (!privilegesError) return
    privilegesError.textContent = settingsErrorText(err)
    privilegesError.hidden = false
  }

  if (privilegesBtn && privilegesSheet) {
    var permUrl = '/api/rooms/' + encodeURIComponent(slug) + '/permissions'
    privilegesBtn.addEventListener('click', function () {
      if (settingsSheet && settingsSheet.open) settingsSheet.close()
      permAll = null
      permMembers = []
      if (privilegesError) privilegesError.hidden = true
      if (privilegesSave) privilegesSave.disabled = true
      renderPrivileges()
      openSheet(privilegesSheet)
      api('GET', permUrl)
        .then(function (d) {
          setPrivileges(d)
          if (privilegesSave) privilegesSave.disabled = false
        })
        .catch(showPrivilegesError)
    })
    privilegesBody.addEventListener('click', function (e) {
      var sw = e.target.closest('[data-perm-action]')
      if (!sw || !permAll) return
      var action = sw.getAttribute('data-perm-action')
      var row = sw.getAttribute('data-perm-row')
      var on = sw.getAttribute('aria-checked') !== 'true'
      if (row === 'all') {
        permAll[action] = on
        permMembers.forEach(function (m) {
          m.permissions[action] = on
        })
      } else {
        permMembers.forEach(function (m) {
          if (String(m.id) === row) m.permissions[action] = on
        })
      }
      renderPrivileges()
    })
    privilegesSave.addEventListener('click', function () {
      if (!permAll) return
      var users = {}
      permMembers.forEach(function (m) {
        users[String(m.id)] = permCopy(m.permissions)
      })
      if (privilegesError) privilegesError.hidden = true
      privilegesSave.disabled = true
      api('PUT', permUrl, { all: permCopy(permAll), users: users })
        .then(function (d) {
          setPrivileges(d)
          privilegesSheet.close()
          toast(T('room.privilegesSaved'), 'success')
        })
        .catch(showPrivilegesError)
        .finally(function () {
          privilegesSave.disabled = false
        })
    })
  }
  if (startsSave && startsInput) {
    startsSave.addEventListener('click', function () {
      var d = startsInput.value ? new Date(startsInput.value) : null
      if (!d || isNaN(d.getTime())) {
        settingsError.textContent = T('room.invalidTime')
        settingsError.hidden = false
        return
      }
      saveSettings({ startsAt: d.toISOString() }, startsSave)
        .then(function () {
          settingsSheet.close()
          toast(T('room.scheduleSaved'), 'success')
        })
        .catch(function () {})
    })
  }
  if (startsClear) {
    startsClear.addEventListener('click', function () {
      saveSettings({ startsAt: null }, startsClear)
        .then(function () {
          settingsSheet.close()
          toast(T('room.scheduleCleared'), 'success')
        })
        .catch(function () {})
    })
  }

  /* ---- Scheduled time + "who's coming" -------------------------------------
     A strip under the top bar while the time is ahead, or for a day after an
     invite to watch: my answer (with a note), and what the others answered.
     Pressing the answers opens the full list with the notes. */

  var startsAt = window.ROOM_STARTS_AT || null
  var scheduleBar = document.getElementById('roomSchedule')
  var scheduleText = document.getElementById('scheduleText')
  var rsvpBox = document.getElementById('rsvpBox')
  var rsvpAvatars = document.getElementById('rsvpAvatars')
  var rsvpCount = document.getElementById('rsvpCount')
  var scheduleTime = document.getElementById('scheduleTime')
  var invitedText = document.getElementById('invitedText')
  var rsvpSummary = document.getElementById('rsvpSummary')
  var rsvpSheet = document.getElementById('rsvpSheet')
  var rsvpList = document.getElementById('rsvpList')
  var rsvpNoteForm = document.getElementById('rsvpNoteForm')
  var rsvpNoteInput = document.getElementById('rsvpNoteInput')
  /* Answers in the order they are listed, with their texts. */
  var RSVP_LABELS = { coming: 'room.rsvpComing', declined: 'room.rsvpDeclined', later: 'room.rsvpLater', pending: 'room.rsvpWaiting' }
  var RSVP_COUNTS = { coming: 'room.rsvpCount', declined: 'room.rsvpCountDeclined', later: 'room.rsvpCountLater', pending: 'room.rsvpCountWaiting' }
  var rsvpItems = []
  var scheduleTimer = null

  function isUpcoming() {
    var t = startsAt ? new Date(startsAt).getTime() : NaN
    return isFinite(t) && t > Date.now()
  }

  function renderSchedule() {
    if (!scheduleBar) return
    var up = isUpcoming()
    var mine = myRsvp()
    scheduleBar.hidden = !up && !rsvpItems.length
    scheduleTime.hidden = !up
    invitedText.hidden = up || !mine
    rsvpBox.hidden = !myUserId || (!up && !mine)
    if (up) {
      scheduleText.textContent = T('room.startsAt', { time: formatWhen(startsAt) }) + ' · ' + timeAgo(startsAt)
      if (!scheduleTimer) scheduleTimer = setInterval(renderSchedule, 30000)
    } else if (scheduleTimer) {
      clearInterval(scheduleTimer)
      scheduleTimer = null
    }
  }

  function setStartsAt(iso) {
    startsAt = iso || null
    window.ROOM_STARTS_AT = startsAt || ''
    renderSchedule()
  }

  function myRsvp() {
    return rsvpItems.filter(function (i) { return Number(i.userId) === myUserId })[0] || null
  }

  function rsvpBy(answer) {
    return rsvpItems.filter(function (i) { return i.answer === answer })
  }

  function renderRsvp() {
    if (!rsvpBox) return
    var coming = rsvpBy('coming')
    rsvpAvatars.innerHTML = coming
      .slice(0, 5)
      .map(function (i) { return avatarHtml(i.name, i.avatarUrl) })
      .join('')
    rsvpCount.textContent = Object.keys(RSVP_COUNTS)
      .filter(function (a) { return rsvpBy(a).length })
      .map(function (a) { return T(RSVP_COUNTS[a], { count: rsvpBy(a).length }) })
      .join(' · ')
    rsvpSummary.hidden = !rsvpItems.length
    var mine = myRsvp()
    rsvpBox.querySelectorAll('[data-rsvp]').forEach(function (b) {
      var on = !!mine && b.getAttribute('data-rsvp') === mine.answer
      b.classList.toggle('btn--primary', on)
      b.setAttribute('aria-pressed', on ? 'true' : 'false')
    })
    rsvpList.innerHTML = Object.keys(RSVP_LABELS)
      .map(function (a) {
        return rsvpBy(a)
          .map(function (i) {
            return (
              '<div class="rsvp-row">' + avatarHtml(i.name, i.avatarUrl) +
              '<span class="rsvp-who"><strong dir="auto">' + esc(i.name) + '</strong>' +
              (i.note ? '<span class="rsvp-note" dir="auto">' + esc(i.note) + '</span>' : '') +
              '</span><span class="rsvp-answer rsvp-answer--' + a + '">' + esc(T(RSVP_LABELS[a])) + '</span></div>'
            )
          })
          .join('')
      })
      .join('')
    renderSchedule()
  }

  function setRsvp(items) {
    rsvpItems = (Array.isArray(items) ? items : []).filter(function (i) { return RSVP_LABELS[i.answer] })
    renderRsvp()
  }

  function postRsvp(body) {
    return api('POST', '/api/rooms/' + encodeURIComponent(slug) + '/rsvp', body).then(function (d) {
      setRsvp(d && d.items)
    })
  }

  function openRsvpSheet() {
    var mine = myRsvp()
    rsvpNoteInput.value = (mine && mine.note) || ''
    rsvpNoteForm.hidden = rsvpBox.hidden
    openSheet(rsvpSheet)
  }

  if (rsvpBox) {
    rsvpBox.addEventListener('click', function (e) {
      var b = e.target.closest('[data-rsvp]')
      if (!b || b.disabled) return
      var next = b.getAttribute('aria-pressed') === 'true' ? null : b.getAttribute('data-rsvp')
      var buttons = rsvpBox.querySelectorAll('[data-rsvp]')
      buttons.forEach(function (x) { x.disabled = true })
      postRsvp({ answer: next })
        .catch(function (err) { toast(errText(err), 'error') })
        .finally(function () {
          buttons.forEach(function (x) { x.disabled = false })
        })
    })
    rsvpSummary.addEventListener('click', openRsvpSheet)
    document.getElementById('rsvpNoteBtn').addEventListener('click', function () {
      openRsvpSheet()
      rsvpNoteInput.focus()
    })
    rsvpNoteForm.addEventListener('submit', function (e) {
      e.preventDefault()
      postRsvp({ note: rsvpNoteInput.value })
        .then(function () { rsvpSheet.close() })
        .catch(function (err) { toast(errText(err), 'error') })
    })
  }
  socket.on('rsvp', function (data) {
    if (data) setRsvp(data.items)
  })
  renderSchedule()
  if (myUserId) {
    api('GET', '/api/rooms/' + encodeURIComponent(slug) + '/rsvp')
      .then(function (d) { setRsvp(d && d.items) })
      .catch(function () {})
  }

  /* ---- Ready check ----------------------------------------------------------
     Anyone can ask "everyone ready?"; the panel lists each viewer's answer
     with a countdown. The starter can start anyway or cancel. The button
     shows / hides the panel while a check runs. */

  var readyBtn = document.getElementById('readyBtn')
  var readyPanel = document.getElementById('readyPanel')
  var readyList = document.getElementById('readyList')
  var readyTimer = document.getElementById('readyTimer')
  var readyBy = document.getElementById('readyBy')
  var readyYes = document.getElementById('readyYes')
  var readyNo = document.getElementById('readyNo')
  var readyStarter = document.getElementById('readyStarterActions')
  var ready = null
  var readyCollapsed = false
  var readyTick = null

  function updateReadyTimer() {
    if (!ready || !readyTimer) return
    readyTimer.textContent = formatTime(Math.max(0, Math.ceil((Number(ready.endsAt) - Date.now()) / 1000)))
  }

  function renderReady() {
    if (!readyPanel) return
    if (readyBtn) readyBtn.classList.toggle('is-active', !!ready)
    if (!ready) {
      readyPanel.hidden = true
      if (readyTick) clearInterval(readyTick)
      readyTick = null
      return
    }
    readyPanel.hidden = readyCollapsed
    var mineStarted = ready.by === socket.id
    readyBy.textContent = mineStarted ? T('room.readyByYou') : T('room.readyBy', { name: ready.byName || '' })
    readyList.innerHTML = ''
    var myAnswer = null
    ;(ready.users || []).forEach(function (u) {
      if (u.id === socket.id) myAnswer = u.ready
      var row = document.createElement('div')
      row.className = 'ready-row'
      row.insertAdjacentHTML('beforeend', avatarHtml(u.name, u.avatarUrl))
      var name = document.createElement('span')
      name.className = 'ready-name'
      name.textContent = u.name + (u.id === socket.id ? ' (' + T('app.you') + ')' : '')
      row.appendChild(name)
      var state = document.createElement('span')
      var kind = u.ready === true ? 'yes' : u.ready === false ? 'no' : 'wait'
      state.className = 'ready-state ready-state--' + kind
      state.innerHTML = icon(kind === 'yes' ? 'check' : kind === 'no' ? 'x' : 'hourglass')
      state.title = T(kind === 'yes' ? 'room.readyYes' : kind === 'no' ? 'room.notYet' : 'room.readyWaiting')
      row.appendChild(state)
      readyList.appendChild(row)
    })
    readyYes.classList.toggle('btn--primary', myAnswer !== false)
    readyYes.setAttribute('aria-pressed', myAnswer === true ? 'true' : 'false')
    readyNo.setAttribute('aria-pressed', myAnswer === false ? 'true' : 'false')
    readyNo.classList.toggle('is-on', myAnswer === false)
    readyYes.classList.toggle('is-on', myAnswer === true)
    readyStarter.hidden = !mineStarted
    updateReadyTimer()
    if (!readyTick) readyTick = setInterval(updateReadyTimer, 1000)
  }

  if (readyBtn) {
    readyBtn.addEventListener('click', function (e) {
      e.stopPropagation()
      if (ready) {
        readyCollapsed = !readyCollapsed
        renderReady()
        return
      }
      if (hostLocked) return hostDenied()
      socket.emit('ready_start')
    })
  }
  if (readyYes) readyYes.addEventListener('click', function () { socket.emit('ready_answer', { ready: true }) })
  if (readyNo) readyNo.addEventListener('click', function () { socket.emit('ready_answer', { ready: false }) })
  var readyForce = document.getElementById('readyForce')
  var readyCancel = document.getElementById('readyCancel')
  if (readyForce) readyForce.addEventListener('click', function () { socket.emit('ready_force') })
  if (readyCancel) readyCancel.addEventListener('click', function () { socket.emit('ready_cancel') })

  socket.on('ready_check', function (data) {
    if (!data) return
    if (!ready) readyCollapsed = false
    ready = data
    renderReady()
  })
  socket.on('ready_done', function (data) {
    if (!ready) return
    ready = null
    renderReady()
    var started = !!(data && data.started)
    playerNotice(started ? 'play' : 'x', T(started ? 'room.readyStarted' : 'room.readyEnded'))
  })
  socket.on('disconnect', function () {
    ready = null
    renderReady()
  })

  /* ---- Continue where the group stopped ------------------------------------
     The first viewer of a room that starts fresh may get `resume_offer`.
     Continue seeks the room there (then play as usual); Start over just
     closes the prompt. */

  var resumePrompt = document.getElementById('resumePrompt')
  var resumeLabel = document.getElementById('resumeLabel')
  var resumeContinue = document.getElementById('resumeContinue')
  var resumeDismiss = document.getElementById('resumeDismiss')
  var resumePos = 0

  function hideResume() {
    if (resumePrompt) resumePrompt.hidden = true
  }

  socket.on('resume_offer', function (data) {
    var pos = Number(data && data.position)
    if (!resumePrompt || !video || !(pos > 0) || hostLocked) return
    resumePos = pos
    resumeLabel.textContent = T('room.continueFrom', { time: formatTime(pos) })
    resumePrompt.hidden = false
  })
  if (resumeContinue) {
    resumeContinue.addEventListener('click', function () {
      hideResume()
      // Keep the re-apply on `loadedmetadata` from snapping back to 0.
      lastSync = {
        isPlaying: !!(lastSync && lastSync.isPlaying),
        currentTime: resumePos,
        playbackRate: currentRate,
        serverTime: Date.now(),
      }
      Room.seekTo(resumePos)
    })
  }
  if (resumeDismiss) resumeDismiss.addEventListener('click', hideResume)
  if (video) video.addEventListener('play', hideResume)

  /* ---- Series rooms: episodes ------------------------------------------------
     Upload / download / local rooms can hold episodes, added one at a time
     (a file or a link). Anyone allowed to control playback can switch
     (Previous / Next, N / P, or Play in the list); members with the "add"
     privilege add, those with "edit" rename and delete.
     A switch arrives as `source_changed` (with `episodeId`) and then
     `episode_changed`: the player loads the new file, paused at its spot. */

  var SERIES_TYPES = ['upload', 'download', 'local']
  var isSeriesType = SERIES_TYPES.indexOf(window.ROOM_TYPE) >= 0
  var episodesBtn = document.getElementById('episodesBtn')
  var episodesSheet = document.getElementById('episodesSheet')
  var episodeListEl = document.getElementById('episodeList')
  var episodeEmpty = document.getElementById('episodeEmpty')
  var episodeListError = document.getElementById('episodeListError')
  var episodeAdd = document.getElementById('episodeAdd')
  var prevEpBtn = document.getElementById('prevEpBtn')
  var nextEpBtn = document.getElementById('nextEpBtn')
  var prevEpEdge = document.getElementById('prevEpEdge')
  var nextEpEdge = document.getElementById('nextEpEdge')
  var roomEpisodeEl = document.getElementById('roomEpisode')
  var roomEpisodeText = document.getElementById('roomEpisodeText')
  var episodes = []
  var episodeFile = window.ROOM_RELEASE || ''
  var renamingId = null
  var confirmDeleteId = null

  function epErrorText(err) {
    var map = {
      episode_is_current: 'room.epIsCurrent',
      episode_adding: 'room.epAdding',
      episode_exists: 'room.epExists',
      episodes_not_supported: 'room.epNotSupported',
      episode_link_unsupported: 'room.epLinkUnsupported',
      episode_not_found: 'room.epNotFound',
      title_required: 'room.epTitleRequired',
      not_room_manager: 'room.notRoomManagerSettings',
      host_only: 'room.hostOnlyDenied',
      no_permission: 'app.noPermission',
    }
    var code = String((err && err.message) || '')
    if (map[code]) return T(map[code])
    // The server's own sentences (upload limits, bad links) read as they are.
    if (/\s/.test(code)) return code
    return errText(err)
  }

  function currentIndex() {
    for (var i = 0; i < episodes.length; i++) if (episodes[i].id === Room.episodeId) return i
    return -1
  }

  /* The current video's name beside the room name: the episode title in a
     series room, else a readable name from the file (or the magnet), hidden
     when that name says nothing (generated from the room name, random). */

  function slugify(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, '')
  }

  /** "The.Movie.2024.1080p.mkv" → "The Movie 2024 1080p"; '' when not meaningful. */
  function readableVideoName(file) {
    var base = String(file || '').split(/[?#]/)[0].split(/[\\/]/).pop() || ''
    try {
      base = decodeURIComponent(base)
    } catch (e) {}
    var stem = base.replace(/\.(mp4|m4v|mkv|webm|mov|avi|wmv|flv|ts|mpe?g|m3u8)$/i, '').trim()
    if (!stem) return ''
    var roomSlug = String(slug || '').toLowerCase()
    var low = stem.toLowerCase()
    // Stored as `<room slug>.<ext>` or `<room slug>-<random>.<ext>`.
    if (roomSlug && (low === roomSlug || low.indexOf(roomSlug + '-') === 0)) return ''
    // A uuid, a long hex / random token, or digits only.
    if (/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(stem)) return ''
    if (/^[0-9a-f]{12,}$/i.test(stem) || /^\d+$/.test(stem)) return ''
    if (!/[\s._-]/.test(stem) && stem.length >= 16 && /\d/.test(stem) && /[a-z]/i.test(stem)) return ''
    var name = stem.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()
    if (!name || slugify(name) === slugify(window.ROOM_NAME)) return ''
    return name
  }

  function renderVideoName() {
    if (!roomEpisodeEl) return
    var series = !!Room.episodeId
    var cur = series ? episodes[currentIndex()] : null
    var name = ''
    var title = ''
    if (series) {
      name = cur ? cur.title : ''
      title = cur ? T('room.episodeN', { n: cur.position }) + ' · ' + cur.title : ''
    } else {
      name = readableVideoName(window.ROOM_RELEASE) || readableVideoName(magnetDisplayName())
      title = name
    }
    roomEpisodeEl.hidden = !name
    if (roomEpisodeText) roomEpisodeText.textContent = name
    else roomEpisodeEl.textContent = name
    roomEpisodeEl.title = title
  }

  function renderEpisodeControls() {
    var series = !!Room.episodeId
    if (episodesBtn) episodesBtn.hidden = !(series || (isSeriesType && canDo('add')))
    var i = currentIndex()
    var canSwitch = series && !hostLocked
    if (prevEpBtn) prevEpBtn.hidden = !(canSwitch && i > 0)
    if (nextEpBtn) nextEpBtn.hidden = !(canSwitch && i >= 0 && i < episodes.length - 1)
    // The same two, at the edges of the video.
    if (prevEpEdge && prevEpBtn) prevEpEdge.hidden = prevEpBtn.hidden
    if (nextEpEdge && nextEpBtn) nextEpEdge.hidden = nextEpBtn.hidden
    renderVideoName()
    if (episodeAdd) episodeAdd.hidden = !canDo('add')
    // Privileges changed while the list is open: redraw its buttons.
    if (episodesSheet && episodesSheet.open && renamingId === null) renderEpisodeList()
  }

  function renderEpisodeList() {
    if (!episodeListEl) return
    var manager = canDo('edit')
    episodeEmpty.hidden = episodes.length > 0
    episodeListEl.hidden = episodes.length === 0
    episodeListEl.innerHTML = episodes
      .map(function (ep) {
        var current = ep.id === Room.episodeId
        var sub = current
          ? '<span class="ep-now">' + esc(T('room.nowPlaying')) + '</span>'
          : ep.lastPosition
            ? esc(T('room.stoppedAt', { time: formatTime(ep.lastPosition) }))
            : ''
        var main =
          ep.id === renamingId
            ? '<input class="input ep-rename" type="text" maxlength="120" value="' + esc(ep.title) + '" data-rename="' + ep.id + '" aria-label="' + esc(T('room.rename')) + '" />'
            : '<div class="list-row-title" dir="auto">' + esc(ep.title) + '</div>' + (sub ? '<div class="list-row-sub">' + sub + '</div>' : '')
        var actions = ''
        if (ep.id === renamingId) {
          actions += '<button class="btn btn--small btn--primary" type="button" data-ep-act="save" data-id="' + ep.id + '" title="' + esc(T('app.save')) + '" aria-label="' + esc(T('app.save')) + '">' + icon('check') + '</button>'
        } else {
          if (!current && !hostLocked) {
            actions += '<button class="btn btn--small" type="button" data-ep-act="play" data-id="' + ep.id + '" title="' + esc(T('room.playEpisode')) + '" aria-label="' + esc(T('room.playEpisode')) + '">' + icon('play') + '</button>'
          }
          if (manager) {
            actions += '<button class="btn btn--small" type="button" data-ep-act="rename" data-id="' + ep.id + '" title="' + esc(T('room.rename')) + '" aria-label="' + esc(T('room.rename')) + '">' + icon('pencil') + '</button>'
            actions +=
              ep.id === confirmDeleteId
                ? '<button class="btn btn--small btn--danger" type="button" data-ep-act="delete" data-id="' + ep.id + '">' + esc(T('app.delete')) + '</button>'
                : '<button class="btn btn--small btn--danger" type="button" data-ep-act="delete" data-id="' + ep.id + '"' +
                  (current ? ' disabled' : '') + ' title="' + esc(T(current ? 'room.epIsCurrent' : 'app.delete')) + '" aria-label="' + esc(T('app.delete')) + '">' + icon('trash') + '</button>'
          }
        }
        return (
          '<div class="list-row ep-row' + (current ? ' is-current' : '') + '">' +
          '<span class="ep-num">' + ep.position + '</span>' +
          '<div class="list-row-main">' + main + '</div>' +
          '<div class="ep-actions">' + actions + '</div>' +
          '</div>'
        )
      })
      .join('')
    var input = episodeListEl.querySelector('.ep-rename')
    if (input) {
      input.focus()
      input.select()
    }
  }

  function setEpisodes(d) {
    episodes = (d && Array.isArray(d.items) ? d.items : []).slice().sort(function (a, b) {
      return a.position - b.position
    })
    // The room became a series (first episode added) or stopped being one.
    // Switches themselves arrive as `source_changed` / `episode_changed`.
    var cid = d && d.currentEpisodeId ? d.currentEpisodeId : null
    if (d && 'currentEpisodeId' in d && (!cid || !Room.episodeId) && cid !== Room.episodeId) {
      var became = !!cid && !Room.episodeId
      Room.episodeId = cid
      Room.emit('episode', { id: cid, became: became })
    }
    // The videos the room has now (room_bookmarks.js drops the others' bookmarks).
    Room.emit('episodes', {
      ids: episodes.map(function (e) {
        return e.id
      }),
    })
    renderEpisodeControls()
    if (episodesSheet && episodesSheet.open) renderEpisodeList()
  }

  /**
   * One episode switch arrives as several events at once (source_changed,
   * episode_changed, episodes_changed), and each asked for the list. Calls
   * that come close together now share one request; a call made while a
   * request is running gets one more request after it, so the list is never
   * older than the last change.
   */
  var epLoad = null
  var epLoadAgain = false
  function loadEpisodes() {
    if (!isSeriesType) return Promise.resolve()
    if (epLoad) {
      epLoadAgain = true
      return epLoad
    }
    epLoad = new Promise(function (resolve) {
      setTimeout(resolve, 250)
    })
      .then(function () {
        epLoadAgain = false
        return api('GET', '/api/rooms/' + encodeURIComponent(slug) + '/episodes')
      })
      .then(setEpisodes)
      .catch(function () {})
      .then(function () {
        epLoad = null
        if (epLoadAgain) {
          epLoadAgain = false
          loadEpisodes()
        }
      })
    return epLoad
  }

  function showListError(err) {
    if (!episodeListError) return toast(epErrorText(err), 'error')
    episodeListError.textContent = epErrorText(err)
    episodeListError.hidden = false
  }

  function playEpisode(id) {
    return api('POST', '/api/rooms/' + encodeURIComponent(slug) + '/episodes/' + id + '/play')
      .then(setEpisodes)
      .catch(function (err) {
        if (episodesSheet && episodesSheet.open) showListError(err)
        else if (err && err.message === 'host_only') hostDenied()
        else toast(epErrorText(err), 'error')
      })
  }

  if (episodesBtn && episodesSheet) {
    episodesBtn.addEventListener('click', function (e) {
      e.stopPropagation()
      renamingId = null
      confirmDeleteId = null
      episodeListError.hidden = true
      renderEpisodeList()
      renderEpisodeControls()
      openSheet(episodesSheet)
      loadEpisodes()
    })
  }
  /**
   * Plays the episode `delta` away from the current one (Previous / Next and
   * the N / P keys). False when this is not a series room or there is none.
   */
  var stepBusy = false
  function stepEpisode(delta) {
    if (!Room.episodeId) return false
    if (hostLocked) {
      hostDenied()
      return true
    }
    var i = currentIndex()
    var j = i + delta
    if (i < 0 || j < 0 || j >= episodes.length) return false
    if (stepBusy) return true
    stepBusy = true
    playEpisode(episodes[j].id).finally(function () {
      stepBusy = false
    })
    return true
  }
  if (prevEpBtn) {
    prevEpBtn.addEventListener('click', function () {
      stepEpisode(-1)
    })
  }
  if (prevEpEdge) prevEpEdge.addEventListener('click', function () { stepEpisode(-1) })
  if (nextEpEdge) nextEpEdge.addEventListener('click', function () { stepEpisode(1) })
  if (nextEpBtn) {
    nextEpBtn.addEventListener('click', function () {
      stepEpisode(1)
    })
  }

  function saveRename(id) {
    var input = episodeListEl.querySelector('[data-rename="' + id + '"]')
    var title = input ? input.value.trim() : ''
    if (!title) return
    api('PATCH', '/api/rooms/' + encodeURIComponent(slug) + '/episodes/' + id, { title: title })
      .then(function (d) {
        renamingId = null
        setEpisodes(d)
      })
      .catch(showListError)
  }

  if (episodeListEl) {
    episodeListEl.addEventListener('click', function (e) {
      var b = e.target.closest('[data-ep-act]')
      if (!b || b.disabled) return
      var id = Number(b.getAttribute('data-id'))
      var act = b.getAttribute('data-ep-act')
      episodeListError.hidden = true
      if (act === 'play') {
        b.disabled = true
        playEpisode(id)
      } else if (act === 'rename') {
        renamingId = id
        confirmDeleteId = null
        renderEpisodeList()
      } else if (act === 'save') {
        saveRename(id)
      } else if (act === 'delete') {
        // Two steps: the first press asks, the second deletes.
        if (confirmDeleteId !== id) {
          confirmDeleteId = id
          renamingId = null
          return renderEpisodeList()
        }
        confirmDeleteId = null
        b.disabled = true
        api('DELETE', '/api/rooms/' + encodeURIComponent(slug) + '/episodes/' + id)
          .then(setEpisodes)
          .catch(function (err) {
            renderEpisodeList()
            showListError(err)
          })
      }
    })
    episodeListEl.addEventListener('keydown', function (e) {
      if (!e.target.matches('.ep-rename')) return
      if (e.key === 'Enter') {
        e.preventDefault()
        saveRename(Number(e.target.getAttribute('data-rename')))
      } else if (e.key === 'Escape') {
        e.preventDefault()
        renamingId = null
        renderEpisodeList()
      }
    })
  }

  /* Add an episode: upload a file (with progress) or a link (downloaded on
     the server; its job is polled until the episode exists). */
  if (episodeAdd) {
    var epTitle = document.getElementById('epTitle')
    var epFile = document.getElementById('epFile')
    var epUrl = document.getElementById('epUrl')
    var epAddBtn = document.getElementById('epAddBtn')
    var epError = document.getElementById('epError')
    var epProgress = document.getElementById('epProgress')
    var epProgressFill = document.getElementById('epProgressFill')
    var epProgressLabel = document.getElementById('epProgressLabel')
    var epMode = 'file'
    var epBusy = false

    var setEpBusy = function (busy, pct, label) {
      epBusy = busy
      epAddBtn.disabled = busy
      epProgress.hidden = !busy
      epProgressFill.style.width = (pct || 0) + '%'
      epProgressLabel.textContent = label || ''
    }
    var showEpError = function (text) {
      setEpBusy(false)
      epError.textContent = text
      epError.hidden = false
    }
    var epDone = function () {
      setEpBusy(false)
      epTitle.value = ''
      epFile.value = ''
      epUrl.value = ''
      toast(T('room.episodeAdded'), 'success')
      loadEpisodes()
    }
    var pollEpisodeJob = function (jobId) {
      var errors = 0
      var tick = function () {
        api('GET', '/api/rooms/download/' + encodeURIComponent(jobId))
          .then(function (job) {
            errors = 0
            if (job.status === 'done') return epDone()
            if (job.status === 'error') return showEpError(job.error ? epErrorText({ message: job.error }) : T('app.downloadFailed'))
            var pct = typeof job.percent === 'number' ? Math.round(job.percent) : 0
            setEpBusy(true, pct, pct + '%' + (job.totalBytes && window.WPDownloads ? ' · ' + WPDownloads.humanBytes(job.totalBytes) : ''))
            setTimeout(tick, 1500)
          })
          .catch(function (err) {
            if (++errors >= 5) return showEpError(epErrorText(err))
            setTimeout(tick, 3000)
          })
      }
      tick()
    }

    episodeAdd.querySelectorAll('[data-ep-mode]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        if (epBusy) return
        epMode = chip.getAttribute('data-ep-mode')
        episodeAdd.querySelectorAll('[data-ep-mode]').forEach(function (c) {
          c.classList.toggle('is-active', c === chip)
        })
        epFile.hidden = epMode !== 'file'
        epUrl.hidden = epMode !== 'link'
        epError.hidden = true
      })
    })

    epAddBtn.addEventListener('click', function () {
      if (epBusy) return
      epError.hidden = true
      var title = epTitle.value.trim()
      var base = '/api/rooms/' + encodeURIComponent(slug) + '/episodes'
      if (epMode === 'link') {
        var link = epUrl.value.trim()
        if (!/^https?:\/\//i.test(link)) return showEpError(T('room.episodeNeedSource'))
        setEpBusy(true, 0, '')
        api('POST', base, { title: title, videoUrl: link })
          .then(function (d) {
            if (d && d.jobId) pollEpisodeJob(d.jobId)
            else epDone()
          })
          .catch(function (err) { showEpError(epErrorText(err)) })
        return
      }
      var file = epFile.files && epFile.files[0]
      if (!file) return showEpError(T('room.episodeNeedSource'))
      var data = new FormData()
      data.append('title', title)
      data.append('video', file)
      setEpBusy(true, 0, '0%')
      var xhr = new XMLHttpRequest()
      xhr.open('POST', base)
      xhr.setRequestHeader('Accept', 'application/json')
      xhr.setRequestHeader('X-WP-Web', '1')
      xhr.setRequestHeader('x-device-id', window.deviceId())
      xhr.upload.addEventListener('progress', function (evt) {
        if (!evt.lengthComputable) return
        var pct = Math.round((evt.loaded / evt.total) * 100)
        setEpBusy(true, pct, pct >= 100 ? T('web.processing') : pct + '%')
      })
      xhr.addEventListener('load', function () {
        var body = {}
        try { body = JSON.parse(xhr.responseText) } catch (e) {}
        if (xhr.status >= 200 && xhr.status < 300 && body.success !== false) return epDone()
        showEpError(xhr.status === 413 ? T('web.errTooLarge') : epErrorText({ message: body.message || 'request_failed' }))
      })
      xhr.addEventListener('error', function () { showEpError(T('room.networkError')) })
      xhr.send(data)
    })
  }

  /** The room switched episode (`source_changed` + `episode_changed`). */
  function onEpisodeSwitch(p) {
    if (!p || !p.episodeId || isExternal || !video) return
    var file = p.videoFilename || ''
    var changed = Room.episodeId !== p.episodeId || file !== episodeFile
    Room.episodeId = p.episodeId
    if (changed) {
      episodeFile = file
      window.ROOM_RELEASE = file
      lastSync = { isPlaying: false, currentTime: Number(p.currentTime) || 0, playbackRate: 1, serverTime: Date.now() }
      hideResume()
      if (Room.dropPersonalSubtitle) Room.dropPersonalSubtitle(p.subtitleFilename)
      var src = typeof p.url === 'string' ? p.url : file ? '/video/' + encodeURIComponent(file) : ''
      if (Room.setEpisodeSource) Room.setEpisodeSource(src)
      Room.emit('episode', { id: p.episodeId, title: p.title || '' })
      if (p.title) playerNotice('film', p.title, 3500)
    }
    loadEpisodes()
  }
  socket.on('source_changed', function (p) {
    if (p && p.episodeId) onEpisodeSwitch(p)
  })
  socket.on('episode_changed', onEpisodeSwitch)
  socket.on('episodes_changed', function () {
    loadEpisodes()
  })
  if (Room.episodeId) loadEpisodes()
  renderEpisodeControls()
  /** Title of the episode playing now ('' when unknown / not a series). */
  Room.episodeTitle = function () {
    var cur = episodes[currentIndex()]
    return cur ? cur.title : ''
  }

  /* ---- Reactions replay -------------------------------------------------------
     Off by default (remembered on this browser). While on, chat messages and
     reactions recorded in earlier watches of this episode show again as the
     playhead passes their time — dimmed, with a history mark. Events fetched
     in windows ahead of the playhead; ones already seen live this session are
     skipped. */

  var REPLAY_KEY = 'wp_replay_reactions'
  var REPLAY_AHEAD = 300
  var replayBtn = document.getElementById('replayBtn')
  var replayOn = false
  try { replayOn = localStorage.getItem(REPLAY_KEY) === '1' } catch (e) {}
  var rEvents = []
  var rIds = {}
  var rFrom = 0
  var rTo = -1
  var rLoading = false
  var rRetryAt = 0
  var rLastT = null
  var rGen = 0
  var rTimer = null
  var liveSeen = []

  function roomTime() {
    if (video) return Math.max(0, (video.currentTime || 0) - syncOffset)
    if (isExternal && vplay) return Math.max(0, vplay.currentTime || 0)
    return 0
  }

  function rememberLive(kind, name, body) {
    liveSeen.push({ k: kind + '|' + name + '|' + body, t: roomTime() })
    if (liveSeen.length > 400) liveSeen.shift()
  }
  function seenLive(ev) {
    var k = ev.kind + '|' + ev.name + '|' + ev.body
    for (var i = 0; i < liveSeen.length; i++) {
      if (liveSeen[i].k === k && Math.abs(liveSeen[i].t - ev.videoTime) < 4) return true
    }
    return false
  }
  Room.on('chat', function (m) {
    if (m && m.text && !m.audioUrl) rememberLive('chat', m.name || Room.displayName(), m.text)
  })
  Room.on('reaction', function (r) {
    if (r && r.emoji) rememberLive('reaction', r.name || '', r.emoji)
  })

  function fetchReplay(from) {
    if (rLoading || Date.now() < rRetryAt) return
    rLoading = true
    var gen = rGen
    var to = from + REPLAY_AHEAD
    var base = '/api/rooms/' + encodeURIComponent(slug) + '/events?to=' + to.toFixed(3)
    var page = function (f, afterId, acc) {
      return api('GET', base + '&from=' + Math.max(0, f).toFixed(3) + (afterId ? '&afterId=' + afterId : '')).then(function (d) {
        var items = (d && d.items) || []
        acc = acc.concat(items)
        if (items.length >= 500 && acc.length < 5000) {
          var last = items[items.length - 1]
          return page(last.videoTime, last.id, acc)
        }
        return acc
      })
    }
    page(from, null, [])
      .then(function (items) {
        if (gen !== rGen) return
        items.forEach(function (ev) {
          if (!ev || rIds[ev.id]) return
          rIds[ev.id] = true
          rEvents.push(ev)
        })
        rEvents.sort(function (a, b) { return a.videoTime - b.videoTime || a.id - b.id })
        rTo = to
      })
      .catch(function () {
        rRetryAt = Date.now() + 15000
      })
      .then(function () {
        if (gen === rGen) rLoading = false
      })
  }

  function resetReplay(t) {
    rGen++
    rEvents = []
    rIds = {}
    rFrom = t
    rTo = t
    rLoading = false
    rRetryAt = 0
    fetchReplay(t)
  }

  function showReplayed(ev) {
    if (ev.kind === 'reaction') {
      if (Room.floatReaction) Room.floatReaction(ev.body, ev.name, false, true)
    } else if (ev.kind === 'chat' && Room.spawnFlyover) {
      Room.spawnFlyover({ name: String(ev.name || ''), text: String(ev.body || '') }, false, true)
    }
  }

  function replayTick() {
    var t = roomTime()
    // First tick or a jump (seek, episode switch): start over from here.
    if (rLastT === null || t < rLastT - 0.5 || t - rLastT > 3) {
      rLastT = t
      if (t < rFrom || t > rTo - 60) resetReplay(t)
      return
    }
    if (t > rTo - 60) fetchReplay(rTo)
    var shown = 0
    for (var i = 0; i < rEvents.length; i++) {
      var ev = rEvents[i]
      if (ev.videoTime > t) break
      if (ev.videoTime <= rLastT) continue
      // A burst (many events at one time) shows a handful, not a flood.
      if (shown < 6 && !seenLive(ev)) {
        showReplayed(ev)
        shown++
      }
    }
    rLastT = t
  }

  function setReplay(on) {
    replayOn = !!on
    try { localStorage.setItem(REPLAY_KEY, replayOn ? '1' : '0') } catch (e) {}
    if (replayBtn) {
      replayBtn.classList.toggle('is-active', replayOn)
      replayBtn.setAttribute('aria-pressed', replayOn ? 'true' : 'false')
      var label = T(replayOn ? 'room.replayReactionsOn' : 'room.replayReactions')
      replayBtn.title = label
      replayBtn.setAttribute('aria-label', label)
    }
    if (rTimer) clearInterval(rTimer)
    rTimer = null
    rLastT = null
    rGen++
    rEvents = []
    rIds = {}
    rTo = -1
    rLoading = false
    if (replayOn) rTimer = setInterval(replayTick, 250)
  }
  if (replayBtn) {
    replayBtn.addEventListener('click', function (e) {
      e.stopPropagation()
      setReplay(!replayOn)
      playerNotice('history', T(replayOn ? 'room.replayOnNotice' : 'room.replayOffNotice'))
    })
    setReplay(replayOn)
  }
  // A new episode / source has its own events.
  function restartReplay() {
    if (!replayOn) return
    rLastT = null
    rTo = -1
    rFrom = 0
    rGen++
    rEvents = []
    rIds = {}
    rLoading = false
  }
  Room.on('episode', restartReplay)
  socket.on('source_changed', restartReplay)

  /* ------------------------------------------------------------------------
     Bridge members for the room_*.js feature files (see window.Room above).
     ------------------------------------------------------------------------ */

  /** This viewer's display name in the room. */
  Room.displayName = function () {
    return getDisplayName() || T('app.anonymous')
  }
  Room.avatarColor = avatarColor
  Room.formatTime = formatTime
  Room.withSyncGuard = withSyncGuard
  Room.lastSync = function () {
    return lastSync
  }
  /** Room-time position (seconds) of a video room; 0 elsewhere. */
  Room.currentTime = function () {
    return video ? Math.max(0, (video.currentTime || 0) - syncOffset) : 0
  }
  Room.duration = function () {
    return video && isFinite(video.duration) ? video.duration : 0
  }
  /** Seek everyone to a room-time position (video rooms). */
  Room.seekTo = function (t) {
    if (video && typeof seekTo === 'function') seekTo((Number(t) || 0) + syncOffset)
  }
})()
