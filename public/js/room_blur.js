/* ==========================================================================
   Blur squares over the video.

   This viewer's own, to cover part of the picture (a logo, a subtitle burnt
   into the film, a spoiler). The button adds a square; drag it to move it,
   drag its corner for the size, click it to show its delete button. They can
   be hidden and shown again, and are kept in this browser per room
   (localStorage `tc_blur_<slug>` = {visible, boxes: [[x, y, w, h]]} as
   fractions of the player, the same shape the app uses). Never sent anywhere.
   ========================================================================== */
;(function () {
  'use strict'
  var Room = window.Room
  var btn = document.getElementById('blurBtn')
  var menu = document.getElementById('blurMenu')
  var host = document.getElementById('playerRotor') || document.getElementById('player')
  if (!Room || !btn || !menu || !host) return

  var T = window.T
  var KEY = 'tc_blur_' + Room.slug
  var MIN = 0.06
  var boxes = []
  var visible = true
  var selected = -1

  var layer = document.createElement('div')
  layer.className = 'blur-layer'
  host.appendChild(layer)

  function clamp(b) {
    var w = Math.min(1, Math.max(MIN, b[2]))
    var h = Math.min(1, Math.max(MIN, b[3]))
    return [Math.min(1 - w, Math.max(0, b[0])), Math.min(1 - h, Math.max(0, b[1])), w, h]
  }
  function load() {
    try {
      var j = JSON.parse(localStorage.getItem(KEY) || 'null')
      if (!j || !Array.isArray(j.boxes)) return
      visible = j.visible !== false
      boxes = j.boxes
        .filter(function (b) {
          return Array.isArray(b) && b.length === 4 && b.every(function (n) { return typeof n === 'number' && isFinite(n) })
        })
        .map(clamp)
    } catch (e) {}
  }
  function save() {
    try {
      if (!boxes.length && visible) localStorage.removeItem(KEY)
      else localStorage.setItem(KEY, JSON.stringify({ visible: visible, boxes: boxes }))
    } catch (e) {}
  }

  function place(el, b) {
    el.style.left = b[0] * 100 + '%'
    el.style.top = b[1] * 100 + '%'
    el.style.width = b[2] * 100 + '%'
    el.style.height = b[3] * 100 + '%'
  }

  /** Follows the pointer from a press on [el] until release; `move(dx, dy)` in fractions of the player. */
  function drag(el, i, move) {
    el.addEventListener('pointerdown', function (e) {
      if (e.button) return
      e.preventDefault()
      e.stopPropagation()
      var r = layer.getBoundingClientRect()
      var x = e.clientX
      var y = e.clientY
      var moved = false
      try { el.setPointerCapture(e.pointerId) } catch (err) {}
      function onMove(ev) {
        var dx = (ev.clientX - x) / r.width
        var dy = (ev.clientY - y) / r.height
        if (Math.abs(ev.clientX - x) + Math.abs(ev.clientY - y) > 3) moved = true
        x = ev.clientX
        y = ev.clientY
        boxes[i] = clamp(move(boxes[i], dx, dy))
        place(layer.children[i], boxes[i])
      }
      function onUp() {
        el.removeEventListener('pointermove', onMove)
        el.removeEventListener('pointerup', onUp)
        el.removeEventListener('pointercancel', onUp)
        if (moved) save()
        else if (el.classList.contains('blur-box')) {
          // A plain click: show or hide this square's delete button.
          selected = selected === i ? -1 : i
          render()
        }
      }
      el.addEventListener('pointermove', onMove)
      el.addEventListener('pointerup', onUp)
      el.addEventListener('pointercancel', onUp)
    })
  }

  function render() {
    layer.textContent = ''
    layer.hidden = !visible || !boxes.length
    btn.classList.toggle('is-active', visible && boxes.length > 0)
    boxes.forEach(function (b, i) {
      var el = document.createElement('div')
      el.className = 'blur-box' + (selected === i ? ' is-selected' : '')
      place(el, b)
      drag(el, i, function (box, dx, dy) { return [box[0] + dx, box[1] + dy, box[2], box[3]] })

      var corner = document.createElement('span')
      corner.className = 'blur-corner'
      drag(corner, i, function (box, dx, dy) { return [box[0], box[1], box[2] + dx, box[3] + dy] })
      el.appendChild(corner)

      if (selected === i) {
        var x = document.createElement('button')
        x.type = 'button'
        x.className = 'blur-remove'
        x.title = T('app.blurRemove')
        x.setAttribute('aria-label', T('app.blurRemove'))
        x.textContent = '×'
        x.addEventListener('pointerdown', function (e) { e.stopPropagation() })
        x.addEventListener('click', function (e) {
          e.stopPropagation()
          boxes.splice(i, 1)
          selected = -1
          save()
          render()
        })
        el.appendChild(x)
      }
      layer.appendChild(el)
    })
    document.getElementById('blurToggle').hidden = !boxes.length
    document.getElementById('blurClear').hidden = !boxes.length
    document.getElementById('blurToggle').textContent = T(visible ? 'app.blurHide' : 'app.blurShow')
  }

  btn.addEventListener('click', function (e) {
    e.stopPropagation()
    menu.hidden = !menu.hidden
  })
  document.addEventListener('click', function (e) {
    if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) menu.hidden = true
  })
  document.getElementById('blurAdd').addEventListener('click', function () {
    var shift = (boxes.length % 4) * 0.05
    boxes.push(clamp([0.35 + shift, 0.35 + shift, 0.3, 0.3]))
    visible = true
    menu.hidden = true
    save()
    render()
  })
  document.getElementById('blurToggle').addEventListener('click', function () {
    visible = !visible
    menu.hidden = true
    save()
    render()
  })
  document.getElementById('blurClear').addEventListener('click', function () {
    boxes = []
    selected = -1
    menu.hidden = true
    save()
    render()
  })

  load()
  render()
})()
