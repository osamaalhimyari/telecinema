/*
 * `stream` rooms: the <video> plays a link on another site directly (or the
 * /ext/:slug relay). mp4 is a plain src; hls uses the browser's own player
 * when it has one (Safari), else hls.js. If the link fails and the room came
 * from a source script, the server is asked once for a fresh link (it then
 * reloads every viewer); otherwise a notice explains it can't be played.
 * Runs before room.js, so the source is attached before sync starts.
 */
;(function () {
  'use strict'

  var video = document.getElementById('video')
  if (!video || !video.hasAttribute('data-stream')) return
  var url = video.getAttribute('data-stream')
  var kind = video.getAttribute('data-stream-kind')
  var canRefresh = video.getAttribute('data-stream-refresh') === '1'
  var notice = document.getElementById('streamNotice')
  var slug = window.ROOM_SLUG
  var failed = false

  function fail() {
    if (failed) return
    failed = true
    var asked = 'wp_stream_refresh_' + slug
    // One refresh per link per tab: a reload that fails again shows the notice.
    if (canRefresh && sessionStorage.getItem(asked) !== url && window.api) {
      sessionStorage.setItem(asked, url)
      window
        .api('POST', '/api/rooms/' + encodeURIComponent(slug) + '/stream/refresh')
        .then(function (d) {
          if (!d || !d.changed) show()
          // changed: the server sends room_video_ready and room.js reloads.
          else setTimeout(function () { location.reload() }, 1500)
        })
        .catch(show)
      return
    }
    show()
  }
  function show() {
    if (notice) notice.hidden = false
  }

  // An http:// link can't play inside the https:// site (the browser blocks it).
  if (location.protocol === 'https:' && /^http:\/\//i.test(url)) {
    show()
    return
  }

  if (kind === 'hls') {
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url
    } else if (window.Hls && window.Hls.isSupported()) {
      var hls = new window.Hls({ enableWorker: true })
      hls.on(window.Hls.Events.ERROR, function (_e, data) {
        if (!data || !data.fatal) return
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) return hls.recoverMediaError()
        fail()
      })
      hls.loadSource(url)
      hls.attachMedia(video)
      window.RoomHls = hls
    } else {
      show()
      return
    }
  }
  video.addEventListener('error', fail)
})()
