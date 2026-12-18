/* ==========================================================================
   Room reactions — the admin emoji catalogue (GET /api/emojis), like the app:
   - the reaction tray shows the room's palette, this session's added emojis
     and a "+" to send any emoji (picked from the catalogue or typed),
   - every reaction (sent or received) plays its admin vibration pattern via
     navigator.vibrate where the browser supports it,
   - the Edit modal's emoji grid is filled from the catalogue.
   The catalogue is cached on this browser with its revision and refreshed
   when the server pushes `emoji_catalog_updated`.
   ========================================================================== */
;(function () {
  'use strict'

  var Room = window.Room
  if (!Room) return

  var CACHE_KEY = 'wp_emoji_catalog'
  var tray = document.getElementById('reactionTray')
  var editGrid = document.getElementById('editEmojiGrid')
  var editInput = document.getElementById('editReactionsInput')

  /** The catalogue: { revision, groups:[{slug,name,pulses}], emojis:[…] } */
  var catalog = null
  try {
    catalog = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null')
  } catch (e) {}

  /* ---- Room palette + session emojis -------------------------------------- */

  /** The room's saved palette (from the server-rendered tray). */
  var roomPalette = []
  if (tray) {
    tray.querySelectorAll('.reaction-btn').forEach(function (b) {
      var e = b.getAttribute('data-reaction')
      if (e) roomPalette.push(e)
    })
  }
  /** Emojis added with "+" during this visit (not saved on the room). */
  var sessionEmojis = []

  function renderTray(list) {
    if (Array.isArray(list)) roomPalette = list.slice()
    if (!tray) return
    tray.innerHTML = ''
    var seen = {}
    roomPalette.concat(sessionEmojis).forEach(function (emoji) {
      if (!emoji || seen[emoji]) return
      seen[emoji] = true
      var btn = document.createElement('button')
      btn.className = 'reaction-btn'
      btn.type = 'button'
      btn.setAttribute('data-reaction', emoji)
      btn.textContent = emoji
      tray.appendChild(btn)
    })
    var add = document.createElement('button')
    add.className = 'rx-add-btn'
    add.type = 'button'
    add.innerHTML = icon('plus')
    add.title = T('app.addEmoji')
    add.setAttribute('aria-label', T('app.addEmoji'))
    tray.appendChild(add)
  }
  Room.renderReactionTray = renderTray
  renderTray()

  if (tray) {
    tray.addEventListener('click', function (e) {
      if (e.target.closest('.rx-add-btn')) {
        e.stopPropagation()
        openPicker()
      }
    })
  }

  /* ---- "+" picker: catalogue by section + type any emoji ------------------ */

  var picker = null
  function buildPicker() {
    picker = document.createElement('dialog')
    picker.className = 'sheet rx-picker'
    picker.innerHTML =
      '<div class="sheet-head"><h2>' + esc(T('app.addEmoji')) + '</h2>' +
      '<button class="btn btn--small" type="button" data-close aria-label="' + esc(T('app.close')) + '" title="' + esc(T('app.close')) + '">' + icon('x') + '</button></div>' +
      '<div class="sheet-body">' +
      '<form class="rx-type-row" data-form>' +
      '<input class="input" maxlength="16" data-input placeholder="' + esc(T('app.addEmojiHint')) + '" autocomplete="off" />' +
      '<button class="btn btn--primary" type="submit">' + esc(T('room.send')) + '</button>' +
      '</form>' +
      '<div class="rx-sections" data-sections></div>' +
      '</div>'
    document.body.appendChild(picker)
    picker.addEventListener('click', function (e) {
      if (e.target === picker || e.target.closest('[data-close]')) return picker.close()
      var opt = e.target.closest('[data-emoji]')
      if (opt) choose(opt.getAttribute('data-emoji'))
    })
    picker.querySelector('[data-form]').addEventListener('submit', function (e) {
      e.preventDefault()
      var input = picker.querySelector('[data-input]')
      var v = firstEmoji(input.value)
      if (!v) return
      input.value = ''
      choose(v)
    })
  }

  /** The first grapheme of what was typed/pasted (keeps ZWJ sequences whole). */
  function firstEmoji(text) {
    text = String(text || '').trim()
    if (!text) return ''
    try {
      if (window.Intl && Intl.Segmenter) {
        var it = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)[Symbol.iterator]()
        var first = it.next()
        if (!first.done) return first.value.segment
      }
    } catch (e) {}
    return Array.from(text)[0] || ''
  }

  function choose(emoji) {
    if (!emoji) return
    if (roomPalette.indexOf(emoji) === -1 && sessionEmojis.indexOf(emoji) === -1) {
      sessionEmojis.push(emoji)
      renderTray()
    }
    if (picker && picker.open) picker.close()
    Room.sendReaction(emoji)
  }

  function sections() {
    var out = []
    var byKey = {}
    if (!catalog || !Array.isArray(catalog.emojis)) return out
    catalog.emojis.forEach(function (e) {
      if (!e || !e.enabled || !e.emoji) return
      var key = String(e.category || '').trim() || 'Other'
      if (!byKey[key]) {
        byKey[key] = { name: key, emojis: [] }
        out.push(byKey[key])
      }
      byKey[key].emojis.push(e.emoji)
    })
    return out
  }

  function sectionsHtml(cls, attr) {
    return sections()
      .map(function (s) {
        return (
          '<div class="rx-section-head">' + esc(s.name) + '</div>' +
          s.emojis
            .map(function (e) {
              return '<button type="button" class="' + cls + '" ' + attr + '="' + esc(e) + '">' + esc(e) + '</button>'
            })
            .join('')
        )
      })
      .join('')
  }

  function openPicker() {
    if (!picker) buildPicker()
    picker.querySelector('[data-sections]').innerHTML =
      '<div class="rx-grid">' + sectionsHtml('rx-opt', 'data-emoji') + '</div>'
    // The player may be in a Document PiP window — open over whichever is used.
    var doc = (tray && tray.ownerDocument) || document
    if (picker.ownerDocument !== doc || !picker.isConnected) doc.body.appendChild(picker)
    try {
      picker.showModal()
    } catch (e) {
      picker.setAttribute('open', '')
    }
    setTimeout(function () {
      var i = picker.querySelector('[data-input]')
      if (i) i.focus()
    }, 30)
  }

  /* ---- Edit modal grid from the catalogue ---------------------------------- */

  function fillEditGrid() {
    if (!editGrid) return
    var current = []
    try {
      current = JSON.parse((editInput && editInput.value) || '[]')
    } catch (e) {}
    var inCatalog = {}
    sections().forEach(function (s) {
      s.emojis.forEach(function (e) {
        inCatalog[e] = true
      })
    })
    // The room's current reactions stay selectable even when the admin has
    // removed or disabled them in the catalogue.
    var extra = current.filter(function (e) {
      return !inCatalog[e]
    })
    var html = ''
    if (extra.length) {
      html += extra
        .map(function (e) {
          return '<button type="button" class="emoji-opt" data-emoji="' + esc(e) + '">' + esc(e) + '</button>'
        })
        .join('')
    }
    html += sectionsHtml('emoji-opt', 'data-emoji')
    if (!html) return
    editGrid.innerHTML = html
    if (typeof Room.refreshEditEmojis === 'function') Room.refreshEditEmojis()
  }

  /* ---- Haptics ----------------------------------------------------------- */

  // Same lengths as the app: long enough to feel like a buzz, not a tick.
  var BUZZ_MS = { light: 45, selection: 30, medium: 60, heavy: 80, vibrate: 80 }

  function patternFor(emoji) {
    if (!catalog || !Array.isArray(catalog.emojis) || !Array.isArray(catalog.groups)) return null
    var entry = null
    for (var i = 0; i < catalog.emojis.length; i++) {
      if (catalog.emojis[i].emoji === emoji) {
        entry = catalog.emojis[i]
        break
      }
    }
    if (!entry || !entry.group) return null
    var group = null
    for (var j = 0; j < catalog.groups.length; j++) {
      if (catalog.groups[j].slug === entry.group) group = catalog.groups[j]
    }
    if (!group || !Array.isArray(group.pulses) || !group.pulses.length) return null
    var pulses = group.pulses.slice().sort(function (a, b) {
      return (a.at || 0) - (b.at || 0)
    })
    // navigator.vibrate pattern: [buzz, gap, buzz, gap, …]
    var pattern = []
    var cursor = 0
    pulses.forEach(function (p) {
      var at = Math.max(0, Number(p.at) || 0)
      var buzz = BUZZ_MS[p.intensity] || BUZZ_MS.vibrate
      if (pattern.length) pattern.push(Math.max(0, at - cursor))
      else if (at > 0) pattern.push(0, at)
      pattern.push(buzz)
      cursor = Math.max(cursor, at) + buzz
    })
    return pattern
  }

  var lastBuzz = 0
  function vibrate(emoji) {
    if (!navigator.vibrate) return
    var pattern = patternFor(emoji)
    if (!pattern) return
    // A burst of reactions would just restart the buzz on every one; past a
    // handful per second they're indistinguishable, so drop the extras.
    var now = Date.now()
    if (now - lastBuzz < 80) return
    lastBuzz = now
    try {
      navigator.vibrate(pattern)
    } catch (e) {}
  }
  Room.reactionPattern = patternFor

  Room.on('reaction', function (r) {
    if (r && r.emoji) vibrate(r.emoji)
  })

  /* ---- Loading the catalogue --------------------------------------------- */

  function load() {
    var rev = catalog && catalog.revision ? '?revision=' + encodeURIComponent(catalog.revision) : ''
    return api('GET', '/api/emojis' + rev)
      .then(function (data) {
        if (data && data.changed !== false && Array.isArray(data.emojis)) {
          catalog = { revision: data.revision, groups: data.groups || [], emojis: data.emojis }
          try {
            localStorage.setItem(CACHE_KEY, JSON.stringify(catalog))
          } catch (e) {}
        }
      })
      .catch(function () {
        /* keep the cached copy — never worth blocking the room over */
      })
      .then(fillEditGrid)
  }

  fillEditGrid()
  load()
  if (Room.socket) Room.socket.on('emoji_catalog_updated', load)

  // Re-sync the grid's selection each time the Edit modal opens.
  var editBtn = document.getElementById('editBtn')
  if (editBtn) editBtn.addEventListener('click', function () {
    setTimeout(fillEditGrid, 0)
  })
})()
