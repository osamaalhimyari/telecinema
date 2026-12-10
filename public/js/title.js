/*
 * IMDb / Cinemeta title page — the app's DetailPage + DetailCubit: backdrop,
 * poster, rating, year, runtime, genres, description; the IMDb episode
 * ratings section for series; and the three ways to a room: torrents
 * (apibay), TopCinema direct download, and iwaatch direct link (movies only).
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
    torrentStatus: 'searching', // searching | found | notFound | failure
    torrents: [],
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
      '</div></div></div>'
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
    var searching = st.torrentStatus === 'searching'
    var hasEpisodes = isSeries && st.detail && st.detail.episodes.length > 0
    var canPick = !searching && (st.torrents.length > 0 || hasEpisodes)
    var label = searching
      ? T('app.torrentSearching')
      : canPick
        ? T(isSeries ? 'app.chooseEpisode' : 'app.chooseQuality')
        : T('app.torrentNotAvailable')
    box.innerHTML =
      '<button class="btn btn--primary" type="button" data-act="torrent"' + (canPick ? '' : ' disabled') + '>' +
      (searching ? '<span class="cat-mini-spin"></span>' : canPick ? icon('play') : icon('ban')) + ' ' + esc(label) + '</button>' +
      '<button class="btn" type="button" data-act="topcinema">' + icon('download') + ' ' + esc(T('app.topcinemaButton')) + '</button>' +
      (isSeries ? '' : '<button class="btn" type="button" data-act="iwaatch">' + icon('link') + ' ' + esc(T('app.iwaatchButton')) + '</button>')
  }

  /* ---- Actions ------------------------------------------------------------- */

  function resolveEpisode(season, episode) {
    var bulk = C.torrents.episodeMatches(st.torrents, season, episode)
    if (bulk.length) return Promise.resolve(bulk)
    return C.torrents.search(name() + ' S' + C.pad(season) + 'E' + C.pad(episode)).then(
      function (list) {
        return C.torrents.episodeMatches(list, season, episode)
      },
      function () {
        return []
      }
    )
  }

  main.addEventListener('click', function (e) {
    if (e.target.closest('[data-retry]')) return location.reload()
    var b = e.target.closest('[data-act]')
    if (!b || b.disabled || !name()) return
    var act = b.getAttribute('data-act')
    var category = isSeries ? 'series' : 'movies'
    if (act === 'torrent') {
      C.pickTorrent({
        title: name(),
        isSeries: isSeries,
        torrents: st.torrents,
        episodes: (st.detail && st.detail.episodes) || [],
        resolveEpisode: resolveEpisode,
        onSelected: function (magnet, roomName) {
          C.openCreate({ name: roomName, type: 'torrent', magnet: magnet, category: category, imdbId: id, thumbnail: poster() })
        },
      })
    } else if (act === 'topcinema') {
      C.pickTopcinema({ title: name(), year: releaseYear(), isSeries: isSeries, category: category, imdbId: id, poster: poster() })
    } else if (act === 'iwaatch') {
      C.pickIwaatch({ title: name(), category: 'movies', imdbId: id, poster: poster() })
    }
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

  /* ---- Load (detail + torrents in parallel) ----------------------------------- */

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
  ;(/^tt\d+$/.test(id) ? C.torrents.search(id) : Promise.resolve([])).then(
    function (list) {
      st.torrents = list
      st.torrentStatus = list.length ? 'found' : 'notFound'
      renderActions()
    },
    function () {
      st.torrentStatus = 'failure'
      renderActions()
    }
  )
})()
