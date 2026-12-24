/*
 * Event theme effects (Admin → Themes): particles and one moving character,
 * drawn on a single layer over every page. The layer never takes clicks and
 * never covers a video: every frame the areas of the players are wiped.
 *
 * The theme is data only (window.EVENT_THEME, checked by the server); this
 * file knows a fixed set of words, the same as the app:
 *   particles: fall | rise | twinkle     character: cross | float | swing | peek
 * Unknown words are skipped, so a newer theme file cannot break the page.
 */
;(function () {
  'use strict'
  var theme = window.EVENT_THEME
  if (!theme || window.__eventThemeOn) return
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  window.__eventThemeOn = true

  var FPS = 30
  // What must stay clean: the pictures themselves (a room's video, an embedded
  // player, the room's cameras), not the page around them.
  var HOLES = 'video, iframe, .cam-tile'
  // Plain symbols (❄ ✦) take the theme's colour; emoji keep their own.
  var SYMBOL_FONT = '"Segoe UI Symbol","Noto Sans Symbols 2","Apple Symbols",sans-serif'
  var EMOJI_FONT = '"Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif'
  function isEmoji(glyph) {
    return (glyph.codePointAt(0) || 0) >= 0x1f000
  }

  var canvas = document.createElement('canvas')
  canvas.id = 'eventThemeLayer'
  canvas.setAttribute('aria-hidden', 'true')
  canvas.style.cssText =
    'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483000;'
  var ctx = canvas.getContext('2d')
  if (!ctx) return

  var W = 0
  var H = 0
  var dpr = 1
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    W = window.innerWidth
    H = window.innerHeight
    canvas.width = Math.round(W * dpr)
    canvas.height = Math.round(H * dpr)
  }

  function rand(a, b) {
    return a + Math.random() * (b - a)
  }
  function pick(list) {
    return list[Math.floor(Math.random() * list.length)]
  }
  /** A steady pseudo-random number in 0..1 for cycle [n] (same every frame). */
  function seeded(n, salt) {
    var x = Math.sin(n * 127.1 + salt * 311.7) * 43758.5453
    return x - Math.floor(x)
  }
  function ease(p) {
    return p <= 0 ? 0 : p >= 1 ? 1 : p * p * (3 - 2 * p)
  }

  /* ---- Particles ------------------------------------------------------- */

  var KINDS = { fall: 1, rise: 1, twinkle: 1 }
  var particles = []
  function build() {
    particles = []
    // Fewer on a small screen: the same look, and a cooler phone.
    var scale = Math.max(0.5, Math.min(1, (W * H) / 600000))
    ;(theme.particles || []).forEach(function (group) {
      if (!group || !KINDS[group.kind] || !group.glyphs || !group.glyphs.length) return
      var count = Math.max(1, Math.round(group.count * scale))
      for (var i = 0; i < count; i++) {
        particles.push({
          kind: group.kind,
          glyph: '',
          color: group.colors && group.colors.length ? pick(group.colors) : '#ffffff',
          x: Math.random(),
          y: Math.random(),
          size: rand(group.size[0], group.size[1]),
          speed: rand(group.speed[0], group.speed[1]) / 100,
          sway: (group.sway || 0) / 100,
          spin: ((group.spin || 0) * Math.PI) / 180,
          alpha: rand(group.opacity[0], group.opacity[1]),
          phase: Math.random() * Math.PI * 2,
        })
        var made = particles[particles.length - 1]
        made.glyph = pick(group.glyphs)
        made.font = made.size + 'px ' + (isEmoji(made.glyph) ? EMOJI_FONT : SYMBOL_FONT)
      }
    })
  }

  function drawParticles(t, dt, light) {
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    // On a light page a pale flake needs an edge to be seen.
    ctx.shadowColor = light ? 'rgba(0,0,0,0.35)' : 'transparent'
    ctx.shadowBlur = light ? 3 : 0
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i]
      var alpha = p.alpha
      if (p.kind === 'fall') {
        p.y += p.speed * dt
        if (p.y > 1.06) {
          p.y = -0.06
          p.x = Math.random()
        }
      } else if (p.kind === 'rise') {
        p.y -= p.speed * dt
        if (p.y < -0.06) {
          p.y = 1.06
          p.x = Math.random()
        }
      } else {
        // twinkle: stays in place and fades in and out.
        alpha = p.alpha * (0.5 + 0.5 * Math.sin(t * p.speed * 12 + p.phase))
      }
      var x = (p.x + Math.sin(t * 0.8 + p.phase) * p.sway) * W
      var y = p.y * H
      ctx.globalAlpha = alpha
      ctx.fillStyle = p.color
      ctx.font = p.font
      if (p.spin) {
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(t * p.spin + p.phase)
        ctx.fillText(p.glyph, 0, 0)
        ctx.restore()
      } else {
        ctx.fillText(p.glyph, x, y)
      }
    }
    ctx.globalAlpha = 1
    ctx.shadowBlur = 0
    ctx.shadowColor = 'transparent'
  }

  /* ---- The character ---------------------------------------------------- */

  var MOTIONS = { cross: 1, float: 1, swing: 1, peek: 1 }
  var hero = theme.character && MOTIONS[theme.character.motion] ? theme.character : null
  var heroImg = null
  var heroRatio = 1
  if (hero) {
    var svg = hero.svg
    if (!/\sxmlns\s*=/.test(svg)) svg = svg.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"')
    var box = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(svg)
    if (box && +box[1] > 0 && +box[2] > 0) heroRatio = +box[2] / +box[1]
    var img = new Image()
    img.onload = function () {
      heroImg = img
    }
    // Loaded as a picture (never as page markup), so it cannot run anything.
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  }

  /** First shown 3 seconds in, then for [duration] every [every] seconds. */
  function drawHero(t) {
    if (!hero || !heroImg) return
    var cycle = hero.every + hero.duration
    var at = t + hero.every - 3
    var n = Math.floor(at / cycle)
    var into = at - n * cycle - hero.every
    if (into < 0) return
    var p = into / hero.duration
    var w = Math.max(40, Math.min(360, (hero.width / 100) * Math.min(W, H)))
    var h = w * heroRatio
    var x = 0
    var y = 0
    var angle = 0
    var flip = false
    var pivotTop = false

    if (hero.motion === 'cross') {
      var leftward = n % 2 === 1
      var travel = -w + p * (W + 2 * w)
      x = leftward ? W - travel - w : travel
      flip = leftward
      var base = hero.lane === 'bottom' ? H - h - 12 : Math.max(8, H * 0.08)
      y = base + Math.sin(p * Math.PI * 6) * h * 0.12
      angle = Math.sin(p * Math.PI * 6 + 1.2) * 0.05
    } else if (hero.motion === 'float') {
      x = (0.1 + 0.8 * seeded(n, 1)) * (W - w) + Math.sin(p * Math.PI * 4) * W * 0.04
      y = H + h * 0.1 - p * (H + h * 1.2)
      angle = Math.sin(p * Math.PI * 4 + 0.6) * 0.1
    } else if (hero.motion === 'swing') {
      x = (0.12 + 0.76 * seeded(n, 2)) * (W - w)
      var shown = Math.min(ease(p / 0.12), ease((1 - p) / 0.12))
      y = -h + shown * h
      angle = Math.sin(t * 2.6) * 0.17 * shown
      pivotTop = true
    } else {
      // peek: up from the bottom edge, looks around, down again.
      x = (0.1 + 0.8 * seeded(n, 3)) * (W - w)
      var up = Math.min(ease(p / 0.15), ease((1 - p) / 0.15))
      y = H - up * h * 0.85
      angle = Math.sin(t * 2.2) * 0.06 * up
    }

    ctx.save()
    ctx.translate(x + w / 2, pivotTop ? y : y + h / 2)
    ctx.rotate(angle)
    if (flip) ctx.scale(-1, 1)
    ctx.drawImage(heroImg, -w / 2, pivotTop ? 0 : -h / 2, w, h)
    ctx.restore()
  }

  /* ---- Nothing over a video -------------------------------------------- */

  var holes = []
  var holesAt = -1
  function wipeVideos(t) {
    // The list of players is looked up once a second; their place every frame.
    if (t - holesAt > 1) {
      holes = Array.prototype.slice.call(document.querySelectorAll(HOLES))
      holesAt = t
    }
    for (var i = 0; i < holes.length; i++) {
      var r = holes[i].getBoundingClientRect()
      if (r.width < 2 || r.height < 2) continue
      ctx.clearRect(Math.floor(r.left) - 1, Math.floor(r.top) - 1, Math.ceil(r.width) + 2, Math.ceil(r.height) + 2)
    }
  }

  /* ---- The loop --------------------------------------------------------- */

  var last = 0
  var clock = 0
  function frame(now) {
    window.requestAnimationFrame(frame)
    if (now - last < 1000 / FPS - 2) return
    var dt = Math.min(0.1, (now - last) / 1000)
    last = now
    clock += dt
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, W, H)
    // A fullscreen video hides this layer anyway.
    if (document.fullscreenElement || document.webkitFullscreenElement) return
    var light = document.documentElement.getAttribute('data-theme') === 'light'
    drawParticles(clock, dt, light)
    drawHero(clock)
    wipeVideos(clock)
  }

  function start() {
    if (!document.body) return
    document.body.appendChild(canvas)
    resize()
    build()
    window.addEventListener('resize', function () {
      resize()
      build()
    })
    last = window.performance.now()
    window.requestAnimationFrame(frame)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
