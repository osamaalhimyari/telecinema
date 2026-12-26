// Sign-in page: fills the background with the most popular movies and series,
// in rows that drift sideways. Decoration only — the posters are not links and
// the whole block ignores the mouse, the keyboard and screen readers.
;(function () {
  var box = document.getElementById('showcase')
  if (!box) return

  function row(items, back, seconds) {
    var el = document.createElement('div')
    el.className = 'showcase-row' + (back ? ' showcase-row--back' : '')
    el.style.setProperty('--showcase-time', seconds + 's')
    // The list twice, so the drift loops without a visible jump.
    items.concat(items).forEach(function (item) {
      var img = document.createElement('img')
      img.className = 'showcase-poster'
      img.src = item.poster
      img.alt = ''
      img.loading = 'lazy'
      img.decoding = 'async'
      img.draggable = false
      img.referrerPolicy = 'no-referrer'
      // A poster that fails to load leaves the row instead of a broken image.
      img.onerror = function () { img.remove() }
      el.appendChild(img)
    })
    return el
  }

  fetch('/api/showcase', { headers: { Accept: 'application/json' } })
    .then(function (r) { return r.ok ? r.json() : null })
    .then(function (body) {
      var items = (body && body.data && body.data.items) || []
      if (items.length < 6) return
      // Enough rows to fill the page from top to bottom (a poster is 132 px
      // wide and half as tall again, 96 px on a phone).
      var poster = window.innerWidth <= 600 ? 96 : 132
      var rows = Math.max(2, Math.min(6, Math.ceil(window.innerHeight / (poster * 1.5 + 14))))
      // Different titles in each row when there are enough of them; a row is
      // never shorter than 14 posters, so it is wider than the screen.
      var step = Math.max(1, Math.floor(items.length / rows))
      var per = Math.min(items.length, Math.max(14, step))
      for (var i = 0; i < rows; i++) {
        var from = (i * step) % items.length
        var part = items.slice(from).concat(items.slice(0, from)).slice(0, per)
        // About six seconds a poster, each row at its own pace.
        box.appendChild(row(part, i % 2 === 1, per * (6 + (i % 3))))
      }
      box.classList.add('is-ready')
    })
    .catch(function () {})
})()
