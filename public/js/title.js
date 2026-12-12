/*
 * IMDb / Cinemeta title page — the app's DetailPage + DetailCubit: backdrop,
 * poster, rating, year, runtime, genres, description; the IMDb episode
 * ratings section for series; and the ways to a room — one button per link
 * source from Admin → Sources (GET /api/sources), drawn in the admin's order.
 */
;(function () {
  'use strict'

  var root = document.getElementById('titlePage')
  if (!root) return
  var C = window.Catalog
  var type = root.getAttribute('data-type') === 'series' ? 'series' : 'movie'
  var id = root.getAttribute('data-id')
  var isSeries = type === 'series'
  var initial = C.recallItem('cinemeta', id)
  var main = document.getElementById('titleMain')
  var hero = document.getElementById('titleHero')

  var st = {
    status: 'loading', // loading | success | failure
    detail: null,
    errorKey: null,
    sources: null, // the buttons, from /api/sources
    pre: {}, // magnet sources found on load: key → { status: searching | found | notFound | failure, list }
  }

  function name() {
    return (st.detail && st.detail.name) || (initial && initial.name) || ''
  }
  /** First 4-digit year of the release info ("2010", "2010–2015"), else ''. */
  function releaseYear() {
    var info = String((st.detail && st.detail.releaseInfo) || (initial && initial.releaseInfo) || '')
    var m = /\d{4}/.exec(info)
    return m ? m[0] : ''
  }
  function poster() {
    return (st.detail && st.detail.poster) || (initial && initial.poster) || null
  }

  /* ---- Rendering ----------------------------------------------------------- */

  function render() {
    if (st.status === 'failure' && !initial) {
      main.innerHTML =
        '<div class="empty title-error"><h2>' + icon('cloud') + ' ' + esc(T('app.errorUnknown')) + '</h2><p>' + esc(C.errKey(st.errorKey)) +
        '</p><button class="btn" type="button" data-retry>' + esc(T('app.retry')) + '</button></div>'
      return
    }
    var d = st.detail
    var bg = (d && d.background) || poster()
    hero.style.backgroundImage = bg ? 'url("' + bg.replace(/"/g, '%22') + '")' : ''
    var year = (d && d.releaseInfo) || (initial && initial.releaseInfo)
    var rating = (d && d.imdbRating) || (initial && initial.imdbRating)
    var genres = (d && d.genres) || (initial && initial.genres) || []
    if (name()) document.title = 'TeleCinema — ' + name()

    var html =
      '<div class="title-head">' +
      (poster() ? '<img class="title-poster" src="' + esc(poster()) + '" alt="" referrerpolicy="no-referrer" />' : '<span class="title-poster"></span>') +
      '<div class="title-info"><h1 dir="auto">' + esc(name()) + '</h1><div class="title-meta">' +
      (rating ? '<span class="title-rating"><b>' + icon('star', 'icon--fill') + '</b> ' + esc(rating) + '</span>' : '') +
      (year ? '<span>' + esc(year) + '</span>' : '') +
      (d && d.runtime ? '<span dir="ltr">' + esc(d.runtime) + '</span>' : '') +
      '</div><button class="btn btn--small title-create" type="button" data-create-empty>' + icon('plus') + ' ' + esc(T('app.createRoom')) + '</button></div></div>'
    if (genres.length) {
      html += '<div class="chips title-genres">' + genres.map(function (g) {
        return '<span class="chip" dir="auto">' + esc(g) + '</span>'
      }).join('') + '</div>'
    }
    if (d && d.description) html += '<p class="title-desc" dir="auto">' + esc(d.description) + '</p>'
    if (st.status === 'loading') html += '<div class="spinner"></div>'
    html += '<section class="imdb-section" id="imdbSection" hidden></section>'
    html += '<div class="title-actions" id="titleActions"></div>'
    main.innerHTML = html
    renderActions()
    if (isSeries && /^tt\d+$/.test(id)) imdb.mount(document.getElementById('imdbSection'))
  }

  function renderActions() {
    var box = document.getElementById('titleActions')
    if (!box) return
    if (!st.sources) {
      box.innerHTML = '<span class="cat-mini-spin"></span>'
      return
    }
    var hasEpisodes = isSeries && st.detail && st.detail.episodes.length > 0
    box.innerHTML = st.sources
      .map(function (src, i) {
        var cls = i === 0 ? 'btn btn--primary' : 'btn'
        if (src.kind === 'magnet' && src.preload) {
          var p = st.pre[src.key] || { status: 'searching', list: [] }
          var searching = p.status === 'searching'
          var canPick = !searching && (p.list.length > 0 || hasEpisodes)
          var label = searching
            ? T('app.torrentSearching')
            : canPick
              ? T(isSeries ? 'app.chooseEpisode' : 'app.chooseQuality')
              : T('app.torrentNotAvailable')
          return (
            '<button class="' + cls + '" type="button" data-src="' + i + '"' + (canPick ? '' : ' disabled') + ' title="' + esc(src.label) + '">' +
            (searching ? '<span class="cat-mini-spin"></span>' : canPick ? icon('play') : icon('ban')) + ' ' + esc(label) + '</button>'
          )
        }
        return '<button class="' + cls + '" type="button" data-src="' + i + '">' + icon(src.icon || 'link') + ' ' + esc(src.label) + '</button>'
      })
      .join('')
  }

  /* ---- Actions ------------------------------------------------------------- */

  main.addEventListener('click', function (e) {
    if (e.target.closest('[data-retry]')) return location.reload()
    if (e.target.closest('[data-create-empty]')) {
      return C.createEmpty({
        name: name(),
        category: isSeries ? 'series' : 'movies',
        imdbId: /^tt\d+$/.test(id) ? id : null,
        thumbnail: poster(),
      })
    }
    var b = e.target.closest('[data-src]')
    if (!b || b.disabled || !name()) return
    var src = st.sources[Number(b.getAttribute('data-src'))]
    var pre = st.pre[src.key]
    C.pickSource(src, {
      title: name(),
      year: releaseYear(),
      isSeries: isSeries,
      category: isSeries ? 'series' : 'movies',
      imdbId: /^tt\d+$/.test(id) ? id : null,
      poster: poster(),
      episodes: (st.detail && st.detail.episodes) || [],
      preloaded: pre && pre.status === 'found' ? pre.list : null,
    })
  })

  /* ---- IMDb episode ratings (ImdbRatingsSection) ------------------------------- */

  var imdb = {
    state: { status: 'loading', seasons: [], selected: null, bySeason: {}, seasonLoading: false, rating: null, votes: null },
    box: null,
    started: false,
    mount: function (box) {
      imdb.box = box
      box.addEventListener('click', function (e) {
        var c = e.target.closest('[data-season]')
        if (c) imdb.select(Number(c.getAttribute('data-season')))
      })
      if (!imdb.started) {
        imdb.started = true
        imdb.init()
      } else imdb.render()
    },
    fetch: function (season) {
      return api('GET', '/api/catalog/imdb/episodes?id=' + encodeURIComponent(id) + '&season=' + season)
    },
    init: function () {
      var s = imdb.state
      imdb
        .fetch(1)
        .then(function (r) {
          if (!r.episodes.length && r.seasons.length && r.seasons.indexOf(1) < 0) return imdb.fetch(r.seasons[0])
          return r
        })
        .then(
          function (r) {
            s.status = 'ready'
            s.rating = r.seriesRating
            s.votes = r.seriesVotes
            s.seasons = r.seasons
            s.selected = r.episodes.length ? r.season : r.seasons.length ? r.seasons[0] : null
            s.bySeason[r.season] = r.episodes
            imdb.render()
          },
          function () {
            s.status = 'failure'
            imdb.render()
          }
        )
    },
    select: function (season) {
      var s = imdb.state
      if (season === s.selected) return
      s.selected = season
      if (s.bySeason[season]) {
        s.seasonLoading = false
        return imdb.render()
      }
      s.seasonLoading = true
      imdb.render()
      imdb.fetch(season).then(
        function (r) {
          s.bySeason[season] = r.episodes
          if (s.selected === season) s.seasonLoading = false
          imdb.render()
        },
        function () {
          if (s.selected === season) s.seasonLoading = false
          imdb.render()
        }
      )
    },
    render: function () {
      var s = imdb.state
      var box = imdb.box
      if (!box || !box.isConnected) return
      // Collapses while loading, on failure, or when IMDb has no seasons.
      if (s.status === 'loading' || s.status === 'failure' || !s.seasons.length) {
        box.hidden = true
        return
      }
      box.hidden = false
      var fmt = function (r) {
        return Number(r).toFixed(1)
      }
      var votes = function (v) {
        return v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1000 ? (v / 1000).toFixed(1) + 'K' : String(v)
      }
      var html =
        '<div class="imdb-head"><h2>' + esc(T('app.imdbEpisodesTitle')) + '</h2>' +
        (s.rating != null ? '<b>' + icon('star', 'icon--fill') + '</b> <strong>' + fmt(s.rating) + '</strong>' + (s.votes != null ? ' <span class="muted">(' + votes(s.votes) + ')</span>' : '') : '') +
        '</div>'
      if (s.seasons.length > 1) {
        html += '<div class="chips imdb-seasons">' + s.seasons.map(function (n) {
          return '<button class="chip' + (n === s.selected ? ' is-active' : '') + '" type="button" data-season="' + n + '">' + esc(T('app.season') + ' ' + n) + '</button>'
        }).join('') + '</div>'
      }
      var eps = s.selected == null ? [] : s.bySeason[s.selected] || []
      if (s.seasonLoading) html += '<div class="imdb-row"><div class="spinner"></div></div>'
      else if (!eps.length) html += '<p class="muted empty">' + esc(T('app.imdbNoEpisodes')) + '</p>'
      else {
        html += '<div class="imdb-row">' + eps.map(function (ep) {
          var label = ep.title ? ep.episode + '. ' + ep.title : 'E' + ep.episode
          return (
            '<div class="imdb-ep"><div class="imdb-thumb">' + icon('tv') +
            (ep.imageUrl ? '<img src="' + esc(ep.imageUrl) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />' : '') +
            '</div><div class="imdb-ep-name" dir="auto" title="' + esc(label) + '">' + esc(label) + '</div><div class="imdb-ep-rating">' +
            (ep.rating == null
              ? '<span class="muted">' + esc(T('app.imdbNotRated')) + '</span>'
              : '<b>' + icon('star', 'icon--fill') + '</b> <strong>' + fmt(ep.rating) + '</strong>' + (ep.votes != null ? ' <span class="muted">(' + votes(ep.votes) + ')</span>' : '')) +
            '</div></div>'
          )
        }).join('') + '</div>'
      }
      box.innerHTML = html
    },
  }

  /* ---- Load (detail + the source buttons in parallel) ------------------------- */

  render()
  C.cinemeta.meta(type, id).then(
    function (d) {
      st.status = 'success'
      st.detail = d
      render()
    },
    function (err) {
      st.status = 'failure'
      st.errorKey = (err && err.message) || 'error_unknown'
      render()
    }
  )
  C.sources.list(type).then(
    function (list) {
      st.sources = list
      list.forEach(function (src) {
        if (src.kind !== 'magnet' || !src.preload) return
        if (!/^tt\d+$/.test(id)) {
          st.pre[src.key] = { status: 'notFound', list: [] }
          return
        }
        st.pre[src.key] = { status: 'searching', list: [] }
        C.findMagnets(src, { title: name() || id, imdbId: id, isSeries: isSeries }).then(
          function (found) {
            st.pre[src.key] = { status: found.length ? 'found' : 'notFound', list: found }
            renderActions()
          },
          function () {
            st.pre[src.key] = { status: 'failure', list: [] }
            renderActions()
          }
        )
      })
      renderActions()
    },
    function () {
      st.sources = []
      renderActions()
    }
  )
})()
