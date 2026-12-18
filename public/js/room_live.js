/* ==========================================================================
   TeleCinema — room extras that match the app (loaded after room.js):
     1. Who is talking: a small dot at the bottom of the movie, always there.
        Grey when nobody talks, green while someone does; a click shows or
        hides the names beside it (kept in this browser).
     2. The emoji button can be dragged anywhere over the player; its tray
        then opens toward the side with more room (kept in this browser).
     3. Fullscreen: a ⋮ button in the controls with the top bar's room actions
        (share, invite, settings, delete…), which are hidden in fullscreen.
   ========================================================================== */
;(function () {
  'use strict'
  var Room = window.Room
  if (!Room || !Room.player) return
  var player = Room.player
  var rotor = document.getElementById('playerRotor') || player

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key)
      localStorage.setItem(key, value)
    } catch (e) {}
    return null
  }

  /* ---- 1. Speaking dot ---------------------------------------------------- */

  var names = {} // socket id -> display name
  var speaking = []
  var showNames = store('tc_speaking_names') !== '0'

  var dot = document.createElement('button')
  dot.type = 'button'
  dot.className = 'speak-dot'
  dot.innerHTML = '<span class="speak-dot-mark"></span><span class="speak-dot-names"></span>'
  rotor.appendChild(dot)
  // Sits just above the controls bar, whatever its height (one or two lines).
  var controlsBar = document.getElementById('controls')
  if (controlsBar && window.ResizeObserver) {
    new ResizeObserver(function () {
      rotor.style.setProperty('--controls-h', controlsBar.offsetHeight + 'px')
    }).observe(controlsBar)
  }
  var dotNames = dot.querySelector('.speak-dot-names')

  function renderDot() {
    var list = speaking
      .map(function (id) {
        return names[id] || ''
      })
      .filter(Boolean)
    var talking = speaking.length > 0
    dot.classList.toggle('is-talking', talking)
    var open = talking && showNames
    dot.classList.toggle('is-open', open)
    dotNames.textContent = open
      ? (list.length ? list.join(', ') + ' ' : '') + T('app.speaking')
      : ''
    dot.title = T(showNames ? 'room.speakingHideNames' : 'room.speakingShowNames')
    dot.setAttribute('aria-label', dot.title)
  }

  dot.addEventListener('click', function (e) {
    e.stopPropagation()
    showNames = !showNames
    store('tc_speaking_names', showNames ? '1' : '0')
    renderDot()
  })

  Room.on('presence', function (users) {
    names = {}
    ;(users || []).forEach(function (u) {
      if (u && u.id) names[u.id] = u.name || ''
    })
    renderDot()
  })
  Room.on('speakers', function (ids) {
    speaking = Array.isArray(ids) ? ids.slice() : []
    renderDot()
  })
  renderDot()

  /* ---- 2. Draggable emoji button ------------------------------------------ */

  var toggle = document.getElementById('reactionToggle')
  var tray = document.getElementById('reactionTray')
  var POS_KEY = 'tc_emoji_btn_pos'
  var MARGIN = 8

  function inPip() {
    return !!(toggle && toggle.closest('.pip-body'))
  }

  function savedPos() {
    var raw = store(POS_KEY)
    if (!raw) return null
    var p = raw.split(',').map(Number)
    return p.length === 2 && isFinite(p[0]) && isFinite(p[1]) ? { x: p[0], y: p[1] } : null
  }

  /** The movie's box on screen: the player, minus the cameras beside it. */
  function area() {
    var r = (player.classList.contains('has-cams') ? rotor : player).getBoundingClientRect()
    return r
  }

  /** Puts the button at [pos] (fractions of the movie) and its tray beside it. */
  function place(pos) {
    if (!toggle || !tray || inPip()) return
    if (!pos) {
      toggle.style.left = toggle.style.top = ''
      tray.style.left = tray.style.top = tray.style.right = tray.style.bottom = ''
      tray.style.flexDirection = tray.style.maxWidth = ''
      return
    }
    var box = area()
    var w = box.width
    var h = box.height
    var size = toggle.offsetWidth || 38
    var x = Math.min(Math.max(pos.x * w, MARGIN), Math.max(MARGIN, w - size - MARGIN))
    var y = Math.min(Math.max(pos.y * h, MARGIN), Math.max(MARGIN, h - size - MARGIN))
    toggle.style.left = x + 'px'
    toggle.style.top = y + 'px'

    // The tray opens toward the side with more room: left or right of the
    // button, and from its top edge down or its bottom edge up.
    var onRight = x + size / 2 > w / 2
    var onBottom = y + size / 2 > h / 2
    tray.style.flexDirection = 'row'
    tray.style.left = onRight ? 'auto' : x + size + 8 + 'px'
    // right / bottom are measured from the player's edges (the cameras may
    // sit beside or under the movie).
    var pw = player.clientWidth
    var ph = player.clientHeight
    tray.style.right = onRight ? pw - x + 8 + 'px' : 'auto'
    tray.style.top = onBottom ? 'auto' : y + 'px'
    tray.style.bottom = onBottom ? ph - y - size + 'px' : 'auto'
    tray.style.maxWidth = Math.max(120, (onRight ? x : w - x - size) - 8 - MARGIN) + 'px'
  }

  if (toggle && tray) {
    var drag = null
    var justDragged = false

    // Moves are followed on the window, so a quick drag that leaves the
    // button before the first move event is still caught.
    function onMove(e) {
      if (!drag || e.pointerId !== drag.id) return
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return
      if (!drag.moved) {
        drag.moved = true
        toggle.classList.add('is-dragging')
      }
      e.preventDefault()
      var r = area()
      var size = toggle.offsetWidth || 38
      place({
        x: (e.clientX - r.left - size / 2) / r.width,
        y: (e.clientY - r.top - size / 2) / r.height,
      })
    }
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', endDrag)
      window.removeEventListener('pointercancel', endDrag)
      if (drag.moved) {
        justDragged = true
        setTimeout(function () {
          justDragged = false
        }, 400)
        toggle.classList.remove('is-dragging')
        var r = area()
        var x = parseFloat(toggle.style.left) / r.width
        var y = parseFloat(toggle.style.top) / r.height
        if (isFinite(x) && isFinite(y)) store(POS_KEY, x.toFixed(4) + ',' + y.toFixed(4))
      }
      drag = null
    }
    toggle.addEventListener('pointerdown', function (e) {
      if (inPip() || e.button > 0) return
      drag = { sx: e.clientX, sy: e.clientY, moved: false, id: e.pointerId }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', endDrag)
      window.addEventListener('pointercancel', endDrag)
    })
    // A drag is not a click: keep the tray as it was.
    toggle.addEventListener(
      'click',
      function (e) {
        if (!justDragged) return
        justDragged = false
        e.stopImmediatePropagation()
        e.preventDefault()
      },
      true
    )
    toggle.style.touchAction = 'none'

    place(savedPos())
    window.addEventListener('resize', function () {
      place(savedPos())
    })
    document.addEventListener('fullscreenchange', function () {
      setTimeout(function () {
        place(savedPos())
      }, 50)
    })
    Room.placeEmojiButton = function () {
      place(savedPos())
    }
  }

  /* ---- 3. Room actions (⋮) in fullscreen ----------------------------------- */

  var extra = document.getElementById('extraButtons')
  var fsBtn = document.getElementById('fullscreen')
  var ACTIONS = ['shareBtn', 'inviteBtn', 'roomSettingsBtn', 'moveBtn', 'replaceLocalBtn', 'editBtn', 'deleteVideoBtn', 'deleteBtn']

  if (extra) {
    var more = document.createElement('button')
    more.type = 'button'
    more.className = 'ctrl-btn fs-more-btn'
    more.id = 'fsMoreBtn'
    more.title = T('room.roomOptions')
    more.setAttribute('aria-label', more.title)
    more.innerHTML = icon('dots')
    extra.appendChild(more)

    var menu = document.createElement('div')
    menu.className = 'fs-more-menu'
    menu.hidden = true
    player.appendChild(menu)

    function isFs() {
      return !!(document.fullscreenElement || document.webkitFullscreenElement || player.classList.contains('is-fullscreen'))
    }

    /** Leaves fullscreen, then runs [fn] once the page layout is back. */
    function outOfFullscreen(fn) {
      if (isFs() && fsBtn) fsBtn.click()
      setTimeout(fn, 350)
    }

    function close() {
      menu.hidden = true
    }

    function open() {
      menu.innerHTML = ''
      ACTIONS.forEach(function (id) {
        var el = document.getElementById(id)
        if (!el || el.hidden || el.disabled) return
        var label = (el.getAttribute('title') || el.textContent || '').trim()
        if (!label) return
        var item = document.createElement('button')
        item.type = 'button'
        item.textContent = label
        item.addEventListener('click', function () {
          close()
          outOfFullscreen(function () {
            el.click()
          })
        })
        menu.appendChild(item)
      })
      var back = document.querySelector('.room-back')
      if (back) {
        var leave = document.createElement('button')
        leave.type = 'button'
        leave.className = 'is-danger'
        leave.textContent = T('app.leaveRoom')
        leave.addEventListener('click', function () {
          close()
          outOfFullscreen(function () {
            window.location.href = back.getAttribute('href') || '/'
          })
        })
        menu.appendChild(leave)
      }
      menu.hidden = false
    }

    more.addEventListener('click', function (e) {
      e.stopPropagation()
      if (menu.hidden) open()
      else close()
    })
    document.addEventListener('click', function (e) {
      if (!menu.hidden && !menu.contains(e.target) && e.target !== more) close()
    })
    document.addEventListener('fullscreenchange', close)
  }
})()
