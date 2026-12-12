/*
 * Cinema (EgyBest) title page — the app's CinemaDetailPage: backdrop, poster,
 * rating, year, runtime, genres, overview, and one action: the servers picker
 * (movie) or season → episode → servers (series). A server is resolved to a
 * direct link (on this server) and the create page opens pre-filled.
 */
;(function () {
  'use strict'

  var root = document.getElementById('cinemaPage')
  if (!root) return
  var C = window.Catalog
  var id = root.getAttribute('data-id')
  var initial = C.recallItem('egybest', id)
  var isSeries = root.getAttribute('data-type') === 'series' || !!(initial && initial.type === 'series')
  var main = document.getElementById('titleMain')
  var hero = document.getElementById('titleHero')
  var st = { status: 'loading', detail: null, errorKey: null }

  function render() {
    var d = st.detail
    if (st.status === 'failure' && !initial) {
      main.innerHTML =
        '<div class="empty title-error"><h2>' + icon('cloud') + ' ' + esc(T('app.errorUnknown')) + '</h2><p>' + esc(C.errKey(st.errorKey)) +
        '</p><button class="btn" type="button" data-retry>' + esc(T('app.retry')) + '</button></div>'
      return
    }
    var posterUrl = (d && d.poster) || (initial && initial.poster)
    var bg = (d && d.background) || posterUrl
    hero.style.backgroundImage = bg ? 'url("' + bg.replace(/"/g, '%22') + '")' : ''
    var name = (d && d.title) || (initial && initial.name) || ''
    var rating = (d && d.rating) || (initial && initial.imdbRating)
    var genres = (d && d.genres) || (initial && initial.genres) || []
    if (name) document.title = 'TeleCinema — ' + name

    var html =
      '<div class="title-head">' +
      (posterUrl ? '<img class="title-poster" src="' + esc(posterUrl) + '" alt="" referrerpolicy="no-referrer" />' : '<span class="title-poster"></span>') +
      '<div class="title-info"><h1 dir="auto">' + esc(name) + '</h1><div class="title-meta">' +
      (rating ? '<span class="title-rating"><b>' + icon('star', 'icon--fill') + '</b> ' + esc(rating) + '</span>' : '') +
      (d && d.year ? '<span>' + esc(d.year) + '</span>' : '') +
      (d && d.runtime ? '<span dir="ltr">' + esc(d.runtime) + '</span>' : '') +
      '</div><button class="btn btn--small title-create" type="button" data-create-empty>' + icon('plus') + ' ' + esc(T('app.createRoom')) + '</button></div></div>'
    if (genres.length) {
      html += '<div class="chips title-genres">' + genres.map(function (g) {
        return '<span class="chip" dir="auto">' + esc(g) + '</span>'
      }).join('') + '</div>'
    }
    if (d && d.overview) html += '<p class="title-desc" dir="auto">' + esc(d.overview) + '</p>'
    if (st.status === 'loading') html += '<div class="spinner"></div>'

    var loading = st.status === 'loading'
    var hasMovie = d && !isSeriesDetail(d) && d.servers.length > 0
    var hasSeries = d && isSeriesDetail(d) && d.seasons.length > 0
    var canPick = !loading && (hasMovie || hasSeries)
    var label = loading
      ? T('app.cinemaLoading')
      : canPick
        ? T(isSeriesDetail(d) ? 'app.chooseEpisode' : 'app.cinemaChooseServer')
        : T('app.cinemaNoServers')
    html +=
      '<div class="title-actions"><button class="btn btn--primary" type="button" data-act="pick"' + (canPick ? '' : ' disabled') + '>' +
      (loading ? '<span class="cat-mini-spin"></span>' : canPick ? icon('download') : icon('ban')) + ' ' + esc(label) + '</button></div>'
    main.innerHTML = html
  }

  function isSeriesDetail(d) {
    return d.type === 'series' || d.seasons.length > 0
  }

  main.addEventListener('click', function (e) {
    if (e.target.closest('[data-retry]')) return location.reload()
    if (e.target.closest('[data-create-empty]')) {
      var cd = st.detail
      return C.createEmpty({
        name: (cd && cd.title) || (initial && initial.name) || '',
        category: (cd ? isSeriesDetail(cd) : isSeries) ? 'series' : 'movies',
        imdbId: (cd && cd.imdbId) || null,
        thumbnail: (cd && cd.poster) || (initial && initial.poster) || null,
      })
    }
    var b = e.target.closest('[data-act]')
    if (!b || b.disabled || !st.detail) return
    var d = st.detail
    if (!isSeriesDetail(d)) {
      C.pickCinemaServer({ roomName: d.title, servers: d.servers, kind: 'movie', id: d.id, isSeries: false, imdbId: d.imdbId, poster: d.poster })
      return
    }
    C.pickCinemaEpisode(d.title, d.seasons).then(function (pick) {
      if (!pick) return
      if (!pick.episode.servers.length) return toast(T('app.cinemaNoServers'))
      C.pickCinemaServer({
        roomName: pick.roomName,
        servers: pick.episode.servers,
        kind: 'season',
        id: pick.seasonId,
        isSeries: true,
        imdbId: pick.episode.imdbId || d.imdbId,
        poster: d.poster,
      })
    })
  })

  render()
  C.cinema.title(isSeries ? 'series' : 'movie', id).then(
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
})()
