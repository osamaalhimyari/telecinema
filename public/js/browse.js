/*
 * Browse page — the app's DiscoverPage / DiscoverCubit: one grid merging the
 * Cinemeta (IMDb) and EgyBest (Cinema) catalogues, shuffled per page, each
 * source paginated on its own; search across both; genre chips in one
 * localized set; local sort; an explicit "Load more"; IMDb ratings filled in
 * the background for Cinemeta cards that came without one.
 *
 * "Recent releases" mode: Cinemeta's per-year "New" catalogue for this year
 * and last year (movie + series), kept to titles already released and sorted
 * by release date, newest first.
 */
;(function () {
  'use strict'

  var page = document.getElementById('browsePage')
  if (!page) return
  var C = window.Catalog
  var LANG = window.LANG === 'ar' ? 'ar' : 'en'

  var st = {
    status: 'loading', // loading | success | failure
    category: 'all',
    query: '',
    items: [],
    genre: null,
    sort: 'default', // default | release | rating
    asc: false,
    cmSkip: 0,
    cinemaPage: 1,
    cmHasMore: true,
    cinemaHasMore: true,
    loadingMore: false,
    errorKey: null,
    recent: false,
    recentSkip: {}, // 'type:year' → next skip
    recentDone: {}, // 'type:year' → no more pages
  }
  var loadToken = 0
  var ratingCache = {}
  var ratingPending = {}

  var grid = document.getElementById('browseGrid')
  var statusBox = document.getElementById('browseStatus')
  var moreBox = document.getElementById('loadMoreBox')
  var moreBtn = document.getElementById('loadMoreBtn')
  var search = document.getElementById('browseSearch')
  var clearBtn = document.getElementById('browseClear')

  function key(i) {
    return i.source + ':' + i.id
  }
  function byKey(k) {
    for (var i = 0; i < st.items.length; i++) if (key(st.items[i]) === k) return st.items[i]
    return null
  }

  /* ---- Loading ------------------------------------------------------------- */

  function types() {
    return st.category === 'all' ? ['movie', 'series'] : st.category === 'movies' ? ['movie'] : ['series']
  }
  function listings() {
    return st.category === 'all' ? ['movies', 'series'] : st.category === 'movies' ? ['movies'] : ['series']
  }

  function fetchCinemeta(isSearch, skip) {
    return Promise.all(
      types().map(function (t) {
        return (isSearch ? C.cinemeta.search(t, st.query) : C.cinemeta.catalog(t, skip)).then(
          function (list) {
            return { ok: true, list: list }
          },
          function (err) {
            return { ok: false, err: err }
          }
        )
      })
    ).then(function (res) {
      var out = { ok: false, step: 0, items: [], errorKey: null }
      res.forEach(function (r) {
        if (!r.ok) {
          out.errorKey = out.errorKey || (r.err && r.err.message) || 'error_unknown'
          return
        }
        out.ok = true
        if (r.list.length > out.step) out.step = r.list.length
        out.items = out.items.concat(r.list)
      })
      return out
    })
  }

  function matchesCategory(c) {
    var series = c.type === 'serie' || c.type === 'series' || c.type === 'anime'
    return st.category === 'all' || (st.category === 'movies' ? !series : series)
  }

  function fetchCinema(isSearch, pg) {
    if (isSearch) {
      return C.cinema.search(st.query).then(
        function (list) {
          return {
            ok: true,
            hasMore: false,
            // Search also returns anime, which has no detail page — dropped like the app.
            items: list
              .filter(function (c) {
                return c.type !== 'anime' && matchesCategory(c)
              })
              .map(C.cinemaToCatalog),
          }
        },
        function () {
          return { ok: false, hasMore: false, items: [] }
        }
      )
    }
    return Promise.all(
      listings().map(function (l) {
        return C.cinema.list(l, pg)
      })
    ).then(
      function (res) {
        var items = []
        var more = false
        res.forEach(function (r) {
          items = items.concat((r.items || []).map(C.cinemaToCatalog))
          if (r.hasMore) more = true
        })
        return { ok: true, hasMore: more, items: items }
      },
      function () {
        return { ok: false, hasMore: false, items: [] }
      }
    )
  }

  function normalize(i) {
    return Object.assign({}, i, { genres: C.genres.localizeAll(i.genres, LANG) })
  }

  /* ---- Recent releases (Cinemeta "New" catalogue by year) ----------------- */

  function releasedAt(i) {
    var t = Date.parse(i.released || '')
    return isNaN(t) ? 0 : t
  }

  function recentKeys() {
    var y = new Date().getFullYear()
    var keys = []
    types().forEach(function (t) {
      keys.push(t + ':' + y, t + ':' + (y - 1))
    })
    return keys
  }

  function fetchRecentPage(reset) {
    var token = loadToken
    if (reset) {
      st.recentSkip = {}
      st.recentDone = {}
    }
    var keys = recentKeys().filter(function (k) {
      return !st.recentDone[k]
    })
    return Promise.all(
      keys.map(function (k) {
        var parts = k.split(':')
        var skip = st.recentSkip[k] || 0
        return C.cinemeta.recent(parts[0], parts[1], skip).then(
          function (list) {
            return { ok: true, key: k, list: list }
          },
          function (err) {
            return { ok: false, key: k, err: err }
          }
        )
      })
    ).then(function (res) {
      if (token !== loadToken) return
      var anyOk = false
      var errorKey = null
      var now = Date.now()
      var base = reset ? [] : st.items
      var seen = {}
      base.forEach(function (i) {
        seen[key(i)] = 1
      })
      var added = []
      res.forEach(function (r) {
        if (!r.ok) {
          errorKey = errorKey || (r.err && r.err.message) || 'error_unknown'
          return
        }
        anyOk = true
        if (!r.list.length) st.recentDone[r.key] = true
        st.recentSkip[r.key] = (st.recentSkip[r.key] || 0) + r.list.length
        r.list.forEach(function (i) {
          var at = releasedAt(i)
          if (!i.id || !at || at > now || seen[key(i)]) return
          seen[key(i)] = 1
          var n = normalize(i)
          if (!n.imdbRating && ratingCache[n.id]) n.imdbRating = ratingCache[n.id]
          added.push(n)
        })
      })
      if (!anyOk) {
        if (reset) {
          st.status = 'failure'
          st.errorKey = errorKey || 'error_unknown'
        } else {
          st.loadingMore = false
          st.cmHasMore = false
        }
        render()
        return
      }
      st.items = base.concat(added)
      st.status = 'success'
      st.cmHasMore = recentKeys().some(function (k) {
        return !st.recentDone[k]
      })
      st.cinemaHasMore = false
      st.loadingMore = false
      st.errorKey = null
      render()
      backfillRatings(added, token)
    })
  }

  function fetchPage(reset) {
    if (st.recent) return fetchRecentPage(reset)
    var token = loadToken
    var skip = reset ? 0 : st.cmSkip
    var pg = reset ? 1 : st.cinemaPage
    var isSearch = st.query !== ''
    return Promise.all([fetchCinemeta(isSearch, skip), fetchCinema(isSearch, pg)]).then(function (r) {
      if (token !== loadToken) return
      var cm = r[0]
      var cine = r[1]
      if (!cm.ok && !cine.ok) {
        if (reset) {
          st.status = 'failure'
          st.errorKey = cm.errorKey || 'error_unknown'
        } else {
          st.loadingMore = false
          st.cmHasMore = false
          st.cinemaHasMore = false
        }
        render()
        return
      }
      var fetched = C.shuffle(cm.items.concat(cine.items))
      var base = reset ? [] : st.items
      var seen = {}
      base.forEach(function (i) {
        seen[key(i)] = 1
      })
      var added = []
      fetched.forEach(function (i) {
        if (!i.id || seen[key(i)]) return
        seen[key(i)] = 1
        var n = normalize(i)
        if (n.source !== 'egybest' && !n.imdbRating && ratingCache[n.id]) n.imdbRating = ratingCache[n.id]
        added.push(n)
      })
      st.items = base.concat(added)
      st.status = 'success'
      st.cmSkip = skip + (cm.step === 0 ? cm.items.length : cm.step)
      st.cinemaPage = pg + 1
      st.cmHasMore = !isSearch && cm.step > 0
      st.cinemaHasMore = !isSearch && cine.hasMore
      st.loadingMore = false
      st.errorKey = null
      render()
      backfillRatings(added, token)
    })
  }

  function load() {
    loadToken++
    ratingPending = {}
    st.status = 'loading'
    st.items = []
    st.cmSkip = 0
    st.cinemaPage = 1
    st.cmHasMore = true
    st.cinemaHasMore = true
    st.loadingMore = false
    st.genre = null
    st.errorKey = null
    render()
    fetchPage(true)
  }

  function loadMore() {
    if (st.loadingMore || !(st.cmHasMore || st.cinemaHasMore) || st.status !== 'success' || st.query) return
    st.loadingMore = true
    renderMore()
    fetchPage(false)
  }

  /* ---- IMDb rating backfill (6 at a time, cached) ------------------------- */

  function backfillRatings(added, token) {
    var todo = added.filter(function (i) {
      return i.source !== 'egybest' && !i.imdbRating && i.id && !ratingPending[i.id]
    })
    if (!todo.length) return
    todo.forEach(function (i) {
      ratingPending[i.id] = 1
    })
    var s = 0
    function nextBatch() {
      if (token !== loadToken || s >= todo.length) return
      var batch = todo.slice(s, s + 6)
      s += 6
      Promise.all(
        batch.map(function (item) {
          if (ratingCache[item.id]) return Promise.resolve([item.id, ratingCache[item.id]])
          return C.cinemeta.meta(item.type, item.id).then(
            function (m) {
              if (m.imdbRating) ratingCache[item.id] = m.imdbRating
              return [item.id, m.imdbRating]
            },
            function () {
              return [item.id, null]
            }
          )
        })
      ).then(function (results) {
        if (token !== loadToken) return
        var found = false
        results.forEach(function (r) {
          if (!r[1]) return
          st.items.forEach(function (it) {
            if (it.id === r[0] && it.source !== 'egybest' && !it.imdbRating) {
              it.imdbRating = r[1]
              found = true
            }
          })
        })
        if (found) {
          if (st.sort === 'rating') renderGrid()
          else patchRatings()
        }
        nextBatch()
      })
    }
    nextBatch()
  }

  /** Adds newly found rating badges without rebuilding the grid. */
  function patchRatings() {
    grid.querySelectorAll('.pc-wrap').forEach(function (w) {
      if (w.querySelector('.pc-rating')) return
      var it = byKey(w.getAttribute('data-key'))
      if (!it || !it.imdbRating) return
      var b = document.createElement('span')
      b.className = 'pc-rating'
      b.innerHTML = icon('star', 'icon--fill') + ' ' + esc(it.imdbRating)
      w.querySelector('.pc-img').appendChild(b)
    })
  }

  /* ---- Derived lists ------------------------------------------------------- */

  function allGenres() {
    var set = []
    st.items.forEach(function (i) {
      i.genres.forEach(function (g) {
        if (set.indexOf(g) < 0) set.push(g)
      })
    })
    return set.sort(function (a, b) {
      return a < b ? -1 : a > b ? 1 : 0
    })
  }
  function year(i) {
    var m = /\d{4}/.exec(i.releaseInfo || '')
    return m ? parseInt(m[0], 10) : -1
  }
  function rating(i) {
    var n = parseFloat(i.imdbRating)
    return isNaN(n) ? -1 : n
  }
  function visibleItems() {
    var list = st.genre
      ? st.items.filter(function (i) {
          return i.genres.indexOf(st.genre) >= 0
        })
      : st.items
    if (st.sort === 'default') {
      if (!st.recent) return list
      // Recent releases: newest release date first.
      return list.slice().sort(function (a, b) {
        return releasedAt(b) - releasedAt(a)
      })
    }
    var f = st.sort === 'release' ? (st.recent ? releasedAt : year) : rating
    // Stable ascending sort, then reversed for descending (same as the app).
    var asc = list
      .map(function (it, idx) {
        return [it, idx]
      })
      .sort(function (a, b) {
        return f(a[0]) - f(b[0]) || a[1] - b[1]
      })
      .map(function (p) {
        return p[0]
      })
    return st.asc ? asc : asc.reverse()
  }

  /* ---- Rendering ----------------------------------------------------------- */

  function render() {
    renderGenres()
    renderGrid()
  }

  function renderGenres() {
    var box = document.getElementById('genreChips')
    var list = allGenres()
    if (!list.length) {
      box.innerHTML = ''
      return
    }
    box.innerHTML =
      '<button class="chip' + (st.genre === null ? ' is-active' : '') + '" type="button" data-genre="">' + esc(T('app.allGenres')) + '</button>' +
      list
        .map(function (g) {
          return '<button class="chip' + (st.genre === g ? ' is-active' : '') + '" type="button" data-genre="' + esc(g) + '" dir="auto">' + esc(g) + '</button>'
        })
        .join('')
  }

  function renderGrid() {
    statusBox.innerHTML = ''
    if (st.status === 'loading') {
      grid.innerHTML = C.skeletonGrid(12)
      moreBox.hidden = true
      return
    }
    if (st.status === 'failure') {
      grid.innerHTML = ''
      moreBox.hidden = true
      statusBox.innerHTML =
        '<div class="empty"><h2>' + icon('cloud') + ' ' + esc(T('app.errorUnknown')) + '</h2><p>' + esc(C.errKey(st.errorKey)) +
        '</p><button class="btn" type="button" data-retry>' + esc(T('app.retry')) + '</button></div>'
      return
    }
    var items = visibleItems()
    if (!items.length) {
      grid.innerHTML = ''
      moreBox.hidden = true
      statusBox.innerHTML = '<div class="empty"><h2>' + esc(T('app.browseNoResults')) + '</h2></div>'
      return
    }
    grid.innerHTML = items
      .map(function (i) {
        return C.posterCard(i)
      })
      .join('')
    renderMore()
  }

  function renderMore() {
    var can = st.status === 'success' && st.query === '' && (st.cmHasMore || st.cinemaHasMore) && visibleItems().length > 0
    moreBox.hidden = !can
    moreBox.innerHTML = st.loadingMore
      ? '<div class="spinner" style="margin:0"></div>'
      : '<button class="btn" type="button" id="loadMoreBtn">' + icon('chevron-down') + ' ' + esc(T('app.loadMore')) + '</button>'
  }

  function renderSortMenu() {
    var menu = document.getElementById('sortMenu')
    var isDefault = st.sort === 'default'
    function item(value, label, checked, disabled) {
      return (
        '<button class="sort-item" type="button" data-sort="' + value + '"' + (disabled ? ' disabled' : '') + '>' +
        '<span class="sort-check">' + (checked ? icon('check') : '') + '</span>' + esc(label) + '</button>'
      )
    }
    menu.innerHTML =
      item('default', T('app.browseSortDefault'), st.sort === 'default') +
      item('release', T('app.browseSortRelease'), st.sort === 'release') +
      item('rating', T('app.browseSortRating'), st.sort === 'rating') +
      '<div class="sort-sep"></div>' +
      item('desc', T('app.browseSortDescending'), !st.asc, isDefault) +
      item('asc', T('app.browseSortAscending'), st.asc, isDefault)
    document.getElementById('sortArrow').innerHTML = isDefault ? '' : icon(st.asc ? 'arrow-up' : 'arrow-down')
  }

  /* ---- Events --------------------------------------------------------------- */

  var debounce = null
  search.addEventListener('input', function () {
    clearBtn.hidden = !search.value
    clearTimeout(debounce)
    var q = search.value.trim()
    debounce = setTimeout(function () {
      if (q === st.query) return
      st.query = q
      if (q) setRecent(false)
      load()
    }, 400)
  })
  clearBtn.addEventListener('click', function () {
    search.value = ''
    clearBtn.hidden = true
    clearTimeout(debounce)
    if (st.query !== '') {
      st.query = ''
      load()
    }
    search.focus()
  })

  var recentBtn = document.getElementById('recentBtn')
  function setRecent(on) {
    st.recent = on
    if (recentBtn) recentBtn.setAttribute('aria-pressed', on ? 'true' : 'false')
  }
  if (recentBtn) {
    recentBtn.addEventListener('click', function () {
      setRecent(!st.recent)
      // Recent releases is a catalogue of its own: leave any search.
      if (st.recent && st.query) {
        search.value = ''
        clearBtn.hidden = true
        st.query = ''
      }
      load()
    })
  }

  document.getElementById('categorySeg').addEventListener('click', function (e) {
    var b = e.target.closest('[data-category]')
    if (!b) return
    var c = b.getAttribute('data-category')
    if (c === st.category) return
    st.category = c
    document.querySelectorAll('#categorySeg [data-category]').forEach(function (x) {
      x.classList.toggle('is-active', x === b)
    })
    load()
  })

  document.getElementById('genreChips').addEventListener('click', function (e) {
    var b = e.target.closest('[data-genre]')
    if (!b) return
    var g = b.getAttribute('data-genre') || null
    st.genre = st.genre === g ? null : g
    render()
  })

  var sortMenu = document.getElementById('sortMenu')
  document.getElementById('sortBtn').addEventListener('click', function (e) {
    e.stopPropagation()
    renderSortMenu()
    sortMenu.hidden = !sortMenu.hidden
  })
  sortMenu.addEventListener('click', function (e) {
    e.stopPropagation()
    var b = e.target.closest('[data-sort]')
    if (!b || b.disabled) return
    var v = b.getAttribute('data-sort')
    if (v === 'asc' || v === 'desc') st.asc = v === 'asc'
    else st.sort = v
    sortMenu.hidden = true
    renderSortMenu()
    renderGrid()
  })
  document.addEventListener('click', function () {
    sortMenu.hidden = true
  })
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') sortMenu.hidden = true
  })

  moreBox.addEventListener('click', function (e) {
    if (e.target.closest('#loadMoreBtn')) loadMore()
  })
  statusBox.addEventListener('click', function (e) {
    if (e.target.closest('[data-retry]')) load()
  })

  C.bindGrid(grid, byKey)
  C.favs.onChange(function () {
    C.refreshHearts(grid)
  })

  renderSortMenu()
  load()
  C.favs.load().catch(function () {})
  void moreBtn
})()
