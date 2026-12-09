/* ==========================================================================
   Quick messages — short texts saved once and sent to a room with one press.
   --------------------------------------------------------------------------
   The list is the same in every room. Signed in, it is saved to the account
   (synced across devices) and cached on this browser per user; signed out it
   stays on this browser (localStorage `wp_quick_messages`).

     Room chat box   the bolt button opens the list; press a message to send
                     it. Long-press (or right-click) the button, or a message,
                     to add / edit / delete.
     Settings page   the "Quick messages" row opens the same editor.

   Exposes window.QuickMessages = { list, add, update, remove, onChange,
   openManager }.
   ========================================================================== */
;(function () {
  'use strict'

  /** The device's list from before account sync (and the signed-out list). */
  var LEGACY_KEY = 'wp_quick_messages'
  var UID = String(window.USER_ID || '')
  /** Signed in: a cache of the account's list, per user. */
  var KEY = UID ? 'wp_quick_messages_u' + UID : LEGACY_KEY
  /** Set once this device merged its old list into the account. */
  var SYNCED_KEY = 'wp_qm_synced_' + UID
  /** Set while local edits are not saved to the account yet (offline). */
  var DIRTY_KEY = 'wp_qm_dirty_' + UID
  var MAX_LEN = 200
  var MAX_ITEMS = 100
  var LONG_PRESS_MS = 500
  var PUSH_DELAY_MS = 500

  /* ---- Store ---------------------------------------------------------------- */

  function clean(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, MAX_LEN)
  }
  function cleanList(v) {
    if (!Array.isArray(v)) return []
    var out = []
    v.forEach(function (t) {
      t = clean(t)
      if (t && out.indexOf(t) < 0) out.push(t)
    })
    return out.slice(0, MAX_ITEMS)
  }
  function read(key) {
    try {
      return cleanList(JSON.parse(localStorage.getItem(key) || '[]'))
    } catch (e) {
      return []
    }
  }
  function list() {
    return read(KEY)
  }
  function flag(key) {
    try {
      return localStorage.getItem(key) === '1'
    } catch (e) {
      return false
    }
  }
  function setFlag(key, on) {
    try {
      if (on) localStorage.setItem(key, '1')
      else localStorage.removeItem(key)
    } catch (e) {}
  }
  var listeners = []
  /** Saves to this browser only (used for lists that came from the account). */
  function store(items) {
    try {
      localStorage.setItem(KEY, JSON.stringify(items))
    } catch (e) {}
    listeners.forEach(function (fn) {
      try {
        fn()
      } catch (e) {}
    })
  }
  /** A local edit: save here, then to the account (debounced). */
  function write(items) {
    store(items)
    if (!UID) return
    setFlag(DIRTY_KEY, true)
    schedulePush()
  }

  /* ---- Account sync (signed in) ----------------------------------------------
     The account's list (GET/PUT /api/quick-messages) wins; this browser keeps
     a per-user cache. The first sync on a device merges the device's old list
     into the account. Edits are PUT whole; offline edits stay marked and are
     sent on the next success. */

  var pushTimer = null
  var editSeq = 0
  function schedulePush() {
    editSeq++
    if (pushTimer) clearTimeout(pushTimer)
    pushTimer = setTimeout(push, PUSH_DELAY_MS)
  }
  function applyServer(items) {
    var next = cleanList(items)
    if (JSON.stringify(next) !== JSON.stringify(list())) store(next)
  }
  function push() {
    pushTimer = null
    if (!UID || !window.api) return
    var seq = editSeq
    window
      .api('PUT', '/api/quick-messages', { items: list() })
      .then(function (d) {
        // A newer edit is on its way; let its PUT settle the list.
        if (seq !== editSeq) return
        setFlag(DIRTY_KEY, false)
        if (d && Array.isArray(d.items)) applyServer(d.items)
      })
      .catch(function () {})
  }
  function initialSync() {
    if (!UID || !window.api) return
    var first = !flag(SYNCED_KEY)
    if (first) {
      // Claim the device's old list for this account, once, so a second
      // account on this browser does not inherit it.
      var legacy = read(LEGACY_KEY)
      if (legacy.length) {
        var cur = list()
        legacy.forEach(function (t) {
          if (cur.indexOf(t) < 0) cur.push(t)
        })
        try {
          localStorage.setItem(KEY, JSON.stringify(cur.slice(0, MAX_ITEMS)))
          localStorage.removeItem(LEGACY_KEY)
        } catch (e) {}
      }
    }
    window
      .api('GET', '/api/quick-messages')
      .then(function (d) {
        var server = cleanList(d && d.items)
        if (first) {
          var merged = server.slice()
          list().forEach(function (t) {
            if (merged.indexOf(t) < 0) merged.push(t)
          })
          merged = merged.slice(0, MAX_ITEMS)
          setFlag(SYNCED_KEY, true)
          if (merged.length !== server.length) write(merged)
          else applyServer(server)
        } else if (flag(DIRTY_KEY)) {
          schedulePush()
        } else {
          applyServer(server)
        }
      })
      .catch(function () {})
  }
  initialSync()
  window.addEventListener('online', function () {
    if (UID && flag(DIRTY_KEY)) schedulePush()
  })
  /** Adds a message (ignored when empty, already saved, or the list is full). */
  function add(text) {
    var t = clean(text)
    var items = list()
    if (!t || items.indexOf(t) >= 0 || items.length >= MAX_ITEMS) return false
    items.push(t)
    write(items)
    return true
  }
  function update(index, text) {
    var t = clean(text)
    var items = list()
    if (!t || index < 0 || index >= items.length) return false
    var other = items.indexOf(t)
    if (other >= 0 && other !== index) return false
    items[index] = t
    write(items)
    return true
  }
  function remove(index) {
    var items = list()
    if (index < 0 || index >= items.length) return
    items.splice(index, 1)
    write(items)
  }
  // Another tab changed the list.
  window.addEventListener('storage', function (e) {
    if (e.key === KEY)
      listeners.forEach(function (fn) {
        fn()
      })
  })

  /**
   * Calls `fn(target)` when `el` (or a child matching `selector`) is held for
   * LONG_PRESS_MS or right-clicked. The click that ends a long press is
   * swallowed, so a hold never also counts as a press.
   */
  function onLongPress(el, selector, fn) {
    var timer = null
    var fired = false
    function match(e) {
      return selector ? e.target.closest(selector) : el
    }
    function cancel() {
      if (timer) clearTimeout(timer)
      timer = null
    }
    el.addEventListener('pointerdown', function (e) {
      var target = match(e)
      if (!target || (e.pointerType === 'mouse' && e.button !== 0)) return
      fired = false
      cancel()
      timer = setTimeout(function () {
        timer = null
        fired = true
        fn(target)
      }, LONG_PRESS_MS)
    })
    ;['pointerup', 'pointerleave', 'pointercancel'].forEach(function (evt) {
      el.addEventListener(evt, cancel)
    })
    el.addEventListener('contextmenu', function (e) {
      var target = match(e)
      if (!target) return
      e.preventDefault()
      cancel()
      if (!fired) fn(target)
    })
    el.addEventListener(
      'click',
      function (e) {
        if (!fired) return
        fired = false
        e.preventDefault()
        e.stopPropagation()
      },
      true
    )
  }

  /* ---- Editor dialog (add / edit / delete) ---------------------------------- */

  var sheet = null
  var listEl, emptyEl, addForm, addInput
  var editing = -1

  function build() {
    sheet = document.createElement('dialog')
    sheet.className = 'sheet qm-sheet'
    sheet.innerHTML =
      '<div class="sheet-head"><h2>' + esc(T('web.quickMessages')) + '</h2></div>' +
      '<div class="sheet-body">' +
      '<form class="qm-add" autocomplete="off">' +
      '<input class="input" type="text" maxlength="' + MAX_LEN + '" placeholder="' + esc(T('web.quickNew')) + '" aria-label="' + esc(T('web.quickNew')) + '" />' +
      '<button class="btn btn--primary qm-icon-btn" type="submit" title="' + esc(T('room.add')) + '" aria-label="' + esc(T('room.add')) + '">' + icon('plus') + '</button>' +
      '</form>' +
      '<div class="qm-list"></div>' +
      '<p class="muted qm-empty">' + esc(T('web.quickEmpty')) + '</p>' +
      '</div>' +
      '<div class="sheet-foot"><button class="btn btn--primary" type="button" data-close>' + esc(T('app.ok')) + '</button></div>'
    document.body.appendChild(sheet)
    listEl = sheet.querySelector('.qm-list')
    emptyEl = sheet.querySelector('.qm-empty')
    addForm = sheet.querySelector('.qm-add')
    addInput = addForm.querySelector('input')

    addForm.addEventListener('submit', function (e) {
      e.preventDefault()
      if (!clean(addInput.value)) return
      add(addInput.value)
      addInput.value = ''
      addInput.focus()
    })
    listEl.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]')
      if (!b) return
      var i = Number(b.getAttribute('data-i'))
      var act = b.getAttribute('data-act')
      if (act === 'edit') {
        editing = i
        render()
      } else if (act === 'delete') {
        editing = -1
        remove(i)
      } else if (act === 'save') {
        saveEdit(i)
      }
    })
    listEl.addEventListener('keydown', function (e) {
      if (!e.target.matches('.qm-edit-input')) return
      if (e.key === 'Enter') {
        e.preventDefault()
        saveEdit(Number(e.target.getAttribute('data-i')))
      } else if (e.key === 'Escape') {
        // Esc leaves the edit, not the whole dialog.
        e.preventDefault()
        editing = -1
        render()
      }
    })
    sheet.addEventListener('click', function (e) {
      if (e.target === sheet || e.target.closest('[data-close]')) sheet.close()
    })
    sheet.addEventListener('close', function () {
      editing = -1
    })
    listeners.push(function () {
      if (sheet.open) render()
    })
  }

  function saveEdit(i) {
    var input = listEl.querySelector('.qm-edit-input')
    if (!input || !clean(input.value)) return
    editing = -1
    if (!update(i, input.value)) render()
  }

  function render() {
    var items = list()
    emptyEl.hidden = items.length > 0
    listEl.innerHTML = items
      .map(function (text, i) {
        if (i === editing) {
          return (
            '<div class="qm-row">' +
            '<input class="input qm-edit-input" type="text" maxlength="' + MAX_LEN + '" data-i="' + i + '" value="' + esc(text) + '" />' +
            '<button class="btn btn--small btn--primary qm-icon-btn" type="button" data-act="save" data-i="' + i + '" title="' + esc(T('app.save')) + '" aria-label="' + esc(T('app.save')) + '">' + icon('check') + '</button>' +
            '</div>'
          )
        }
        return (
          '<div class="qm-row">' +
          '<span class="qm-text" dir="auto">' + esc(text) + '</span>' +
          '<button class="btn btn--small qm-icon-btn" type="button" data-act="edit" data-i="' + i + '" title="' + esc(T('room.edit')) + '" aria-label="' + esc(T('room.edit')) + '">' + icon('pencil') + '</button>' +
          '<button class="btn btn--small btn--danger qm-icon-btn" type="button" data-act="delete" data-i="' + i + '" title="' + esc(T('app.delete')) + '" aria-label="' + esc(T('app.delete')) + '">' + icon('trash') + '</button>' +
          '</div>'
        )
      })
      .join('')
    var input = listEl.querySelector('.qm-edit-input')
    if (input) {
      input.focus()
      input.select()
    }
  }

  /** Opens the editor; `editIndex` starts with that message ready to edit. */
  function openManager(editIndex) {
    if (!sheet) build()
    editing = typeof editIndex === 'number' ? editIndex : -1
    render()
    if (!sheet.open) sheet.showModal()
    if (editing < 0) addInput.focus()
  }

  window.QuickMessages = {
    list: list,
    add: add,
    update: update,
    remove: remove,
    onChange: function (fn) {
      listeners.push(fn)
    },
    openManager: openManager,
  }

  /* ---- Settings page -------------------------------------------------------- */

  var settingsRow = document.getElementById('quickMessagesRow')
  if (settingsRow) {
    var countEl = document.getElementById('quickMessagesCount')
    var showCount = function () {
      if (countEl) countEl.textContent = String(list().length)
    }
    settingsRow.addEventListener('click', function () {
      openManager()
    })
    listeners.push(showCount)
    showCount()
  }

  /* ---- Room chat box -------------------------------------------------------- */

  var btn = document.getElementById('chatQuick')
  var pop = document.getElementById('quickPop')
  var Room = window.Room
  if (!btn || !pop || !Room || !Room.sendChat) return

  function renderPop() {
    pop.innerHTML =
      list()
        .map(function (text, i) {
          return '<button class="qm-chip" type="button" data-i="' + i + '" dir="auto">' + esc(text) + '</button>'
        })
        .join('') +
      '<button class="qm-chip qm-chip--edit" type="button" data-manage title="' + esc(T('room.edit')) + '" aria-label="' + esc(T('room.edit')) + '">' + icon('pencil') + '</button>'
  }
  function closePop() {
    pop.hidden = true
    btn.setAttribute('aria-expanded', 'false')
  }
  function openPop() {
    // Nothing saved yet: go straight to adding one.
    if (!list().length) return openManager()
    renderPop()
    pop.hidden = false
    btn.setAttribute('aria-expanded', 'true')
  }

  btn.addEventListener('click', function () {
    if (pop.hidden) openPop()
    else closePop()
  })
  onLongPress(btn, null, function () {
    closePop()
    openManager()
  })

  pop.addEventListener('click', function (e) {
    if (e.target.closest('[data-manage]')) {
      closePop()
      return openManager()
    }
    var chip = e.target.closest('[data-i]')
    if (!chip) return
    var text = list()[Number(chip.getAttribute('data-i'))]
    closePop()
    if (text) Room.sendChat(text)
  })
  onLongPress(pop, '[data-i]', function (chip) {
    closePop()
    openManager(Number(chip.getAttribute('data-i')))
  })

  document.addEventListener('click', function (e) {
    if (pop.hidden || pop.contains(e.target) || btn.contains(e.target)) return
    closePop()
  })
  listeners.push(function () {
    if (!pop.hidden) {
      if (list().length) renderPop()
      else closePop()
    }
  })
})()
