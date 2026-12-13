/*
 * Shared catalogue code for the Browse, title, Cinema title and Favorites
 * pages — the website twin of the app's browse / cinema / favorites / imdb /
 * topcinema / iwaatch features.
 *
 *   Catalog.cinemeta     Cinemeta (IMDb) catalogue — called straight from the
 *                        browser (it sends Access-Control-Allow-Origin: *)
 *   Catalog.cinema       EgyBest ("Cinema") catalogue — through this server
 *   Catalog.torrents     apibay search (through this server) + classification
 *   Catalog.genres       one localized genre set (GenreMap in the app)
 *   Catalog.favs         group favorites + the heart (toggle / groups sheet)
 *   Catalog.posterCard   one poster tile (PosterCard + SourceBadge)
 *   Catalog.pick*        the source pickers; each ends on the create page
 *
 * Needs ui.js (T, api, toast, esc, errText).
 */
;(function () {
  'use strict'

  var CINEMETA = 'https://v3-cinemeta.strem.io'

  /* ---- Small helpers ------------------------------------------------------- */

  function str(v) {
    var s = v == null ? '' : String(v).trim()
    return s ? s : null
  }
  function strList(v) {
    if (!Array.isArray(v)) return []
    return v
      .map(function (x) {
        return x == null ? '' : String(x).trim()
      })
      .filter(Boolean)
  }
  function pad(n) {
    return String(n).padStart(2, '0')
  }
  function shuffle(list) {
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1))
      var t = list[i]
      list[i] = list[j]
      list[j] = t
    }
    return list
  }
  function getJson(url, timeoutMs) {
    var ctrl = new AbortController()
    var timer = setTimeout(function () {
      ctrl.abort()
    }, timeoutMs || 20000)
    return fetch(url, { signal: ctrl.signal })
      .then(function (r) {
        if (r.status === 404) throw Object.assign(new Error('error_not_found'), { status: 404 })
        if (!r.ok) throw new Error('error_request_failed')
        return r.json()
      })
      .catch(function (e) {
        if (e && e.name === 'AbortError') throw new Error('error_timeout')
        throw e
      })
      .finally(function () {
        clearTimeout(timer)
      })
  }
  /** Translated text for an error key like `topcinema_not_found` (falls back to common.error). */
  function errKey(key) {
    return errText({ message: key || 'error_unknown' })
  }

  /* ---- Catalogue item (CatalogItem in the app) ------------------------------ */

  /** The saved favorite JSON — the app's CatalogItem.toJson(). */
  function toJson(item) {
    var o = { id: item.id, name: item.name, type: item.type }
    if (item.poster) o.poster = item.poster
    if (item.imdbRating) o.imdbRating = item.imdbRating
    if (item.releaseInfo) o.releaseInfo = item.releaseInfo
    o.genres = item.genres || []
    o.source = item.source || 'cinemeta'
    return o
  }
  /** CatalogItem.fromJson — tolerant of missing / loosely typed fields. */
  function fromJson(j) {
    j = j || {}
    return {
      id: str(j.id != null ? j.id : j.imdb_id) || '',
      name: str(j.name) || '',
      type: str(j.type) || 'movie',
      poster: str(j.poster),
      imdbRating: str(j.imdbRating),
      releaseInfo: str(j.releaseInfo != null ? j.releaseInfo : j.year),
      genres: strList(j.genres),
      source: str(j.source) || 'cinemeta',
    }
  }
  function titleUrl(item) {
    return item.source === 'egybest'
      ? '/cinema/title/' + encodeURIComponent(item.type) + '/' + encodeURIComponent(item.id)
      : '/title/' + encodeURIComponent(item.type) + '/' + encodeURIComponent(item.id)
  }
  /** Keeps the tapped tile so the title page can draw its header at once (the app's `extra`). */
  function rememberItem(item) {
    try {
      sessionStorage.setItem('wp_item_' + item.source + ':' + item.id, JSON.stringify(toJson(item)))
    } catch (e) {}
  }
  function recallItem(source, id) {
    try {
      var raw = sessionStorage.getItem('wp_item_' + source + ':' + id)
      return raw ? fromJson(JSON.parse(raw)) : null
    } catch (e) {
      return null
    }
  }

  /* ---- Cinemeta (direct from the browser) ----------------------------------- */

  function cmItem(m, fallbackType) {
    return {
      id: str(m.id != null ? m.id : m.imdb_id) || '',
      name: str(m.name) || '',
      type: str(m.type) || fallbackType,
      poster: str(m.poster),
      imdbRating: str(m.imdbRating),
      releaseInfo: str(m.releaseInfo != null ? m.releaseInfo : m.year),
      released: str(m.released),
      genres: strList(m.genres || m.genre),
      source: 'cinemeta',
    }
  }
  function cmMetas(url, type) {
    return getJson(url).then(function (j) {
      if (!j || !Array.isArray(j.metas)) return []
      return j.metas
        .filter(function (m) {
          return m && typeof m === 'object'
        })
        .map(function (m) {
          return cmItem(m, type)
        })
        .filter(function (i) {
          return i.id && i.name
        })
    })
  }
  var cinemeta = {
    catalog: function (type, skip) {
      var path = skip > 0 ? '/catalog/' + type + '/top/skip=' + skip + '.json' : '/catalog/' + type + '/top.json'
      return cmMetas(CINEMETA + path, type)
    },
    search: function (type, query) {
      return cmMetas(CINEMETA + '/catalog/' + type + '/top/search=' + encodeURIComponent(query) + '.json', type)
    },
    /**
     * Cinemeta's "New" catalogue: titles of one release year (50 per page,
     * popularity order, may include upcoming titles). The caller keeps only
     * `released <= now` and sorts by `released`. A year Cinemeta does not list
     * yet answers 404 → empty.
     */
    recent: function (type, year, skip) {
      var extra = 'genre=' + year + (skip > 0 ? '&skip=' + skip : '')
      return cmMetas(CINEMETA + '/catalog/' + type + '/year/' + extra + '.json', type).catch(function (e) {
        if (e && e.status === 404) return []
        throw e
      })
    },
    meta: function (type, id) {
      return getJson(CINEMETA + '/meta/' + type + '/' + encodeURIComponent(id) + '.json').then(function (j) {
        var m = j && j.meta
        if (!m || typeof m !== 'object') throw new Error('error_not_found')
        var seen = {}
        var episodes = []
        ;(Array.isArray(m.videos) ? m.videos : []).forEach(function (v) {
          if (!v || typeof v !== 'object') return
          var s = parseInt(v.season, 10) || 0
          var e = parseInt(v.episode != null ? v.episode : v.number, 10) || 0
          if (s < 1 || e < 1 || seen[s + 'x' + e]) return
          seen[s + 'x' + e] = 1
          episodes.push({ season: s, episode: e, name: str(v.name || v.title) })
        })
        episodes.sort(function (a, b) {
          return a.season - b.season || a.episode - b.episode
        })
        return {
          id: str(m.id || m.imdb_id) || id,
          name: str(m.name) || '',
          type: str(m.type) || type,
          poster: str(m.poster),
          background: str(m.background),
          description: str(m.description),
          imdbRating: str(m.imdbRating),
          releaseInfo: str(m.releaseInfo != null ? m.releaseInfo : m.year),
          runtime: str(m.runtime),
          genres: strList(m.genres || m.genre),
          episodes: episodes,
        }
      })
    },
  }

  /* ---- EgyBest / Cinema (through this server) ------------------------------- */

  function isSeriesType(t) {
    return t === 'serie' || t === 'series' || t === 'anime'
  }
  /** CinemaItem.toCatalogItem — `source: 'egybest'`, id as a string. */
  function cinemaToCatalog(c) {
    return {
      id: String(c.id),
      name: c.title,
      type: isSeriesType(c.type) ? 'series' : 'movie',
      poster: c.poster || null,
      imdbRating: c.rating || null,
      releaseInfo: c.subtitle || null,
      genres: c.genres || [],
      source: 'egybest',
    }
  }
  var cinema = {
    list: function (listing, page) {
      return api('GET', '/api/catalog/cinema/list?listing=' + listing + '&page=' + page)
    },
    search: function (q) {
      return api('GET', '/api/catalog/cinema/search?q=' + encodeURIComponent(q)).then(function (d) {
        return d.items || []
      })
    },
    title: function (type, id) {
      return api('GET', '/api/catalog/cinema/title/' + type + '/' + encodeURIComponent(id)).then(function (d) {
        return d.detail
      })
    },
    season: function (id) {
      return api('GET', '/api/catalog/cinema/season/' + id).then(function (d) {
        return d.episodes || []
      })
    },
    resolve: function (kind, id, server) {
      if (server.isDirect) {
        return Promise.resolve([
          {
            url: server.link,
            qualityLabel: server.qualityLabel || 'SD',
            isHls: server.link.toLowerCase().indexOf('.m3u8') >= 0,
          },
        ])
      }
      // Runs the `egybest` source script (Admin → Sources).
      return api('POST', '/api/sources/egybest/resolve', { ref: { kind: kind, id: id, link: server.link } }).then(function (d) {
        return (d.results || [])
          .filter(function (r) {
            return r.url
          })
          .map(function (r) {
            return { url: r.url, qualityLabel: r.quality || r.label, isHls: r.kind === 'hls' }
          })
      })
    },
  }

  /* ---- Genres (GenreMap) ----------------------------------------------------- */

  var GENRES = [
    ['Action', 'حركة'], ['Adventure', 'مغامرة'], ['Animation', 'رسوم متحركة'], ['Comedy', 'كوميديا'],
    ['Crime', 'جريمة'], ['Documentary', 'وثائقي'], ['Drama', 'دراما'], ['Family', 'عائلي'],
    ['Fantasy', 'فانتازيا'], ['History', 'تاريخ'], ['Horror', 'رعب'], ['Music', 'موسيقى'],
    ['Mystery', 'غموض'], ['Romance', 'رومانسية'], ['Science Fiction', 'خيال علمي'],
    ['TV Movie', 'فيلم تلفزيوني'], ['Thriller', 'إثارة'], ['War', 'حرب'], ['Western', 'غربي'],
    ['Action & Adventure', 'حركة ومغامرة'], ['Kids', 'أطفال'], ['News', 'أخبار'], ['Reality', 'واقع'],
    ['Sci-Fi & Fantasy', 'خيال علمي وفانتازيا'], ['Soap', 'أوبرا صابونية'], ['Talk', 'برامج حوارية'],
    ['War & Politics', 'حرب وسياسة'],
  ]
  var AR_ALIASES = { 'رومنسية': 'رومانسية', 'اكشن': 'حركة', 'مغامرات': 'مغامرة', 'دراما إذاعية': 'أوبرا صابونية' }
  var byEn = {}
  var byAr = {}
  GENRES.forEach(function (g) {
    byEn[g[0].toLowerCase()] = g
    byAr[g[1]] = g
  })
  var genres = {
    localize: function (raw, lang) {
      var key = String(raw).trim()
      var entry = byEn[key.toLowerCase()] || byAr[key]
      if (!entry && AR_ALIASES[key]) entry = byAr[AR_ALIASES[key]]
      if (!entry) return key
      return lang === 'ar' ? entry[1] : entry[0]
    },
    localizeAll: function (list, lang) {
      var out = []
      ;(list || []).forEach(function (g) {
        var l = genres.localize(g, lang)
        if (l && out.indexOf(l) < 0) out.push(l)
      })
      return out
    },
  }

  /* ---- Torrent options (shared by every magnet source) ---------------------- */

  function humanSize(bytes) {
    if (!(bytes > 0)) return ''
    var units = ['B', 'KB', 'MB', 'GB', 'TB']
    var v = bytes
    var u = 0
    while (v >= 1024 && u < units.length - 1) {
      v /= 1024
      u++
    }
    return (v >= 100 || u === 0 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[u]
  }
  var torrents = {
    episodeMatches: function (list, season, episode) {
      return list
        .filter(function (t) {
          return t.episode === episode && t.season === season
        })
        .sort(function (a, b) {
          return b.seeders - a.seeders
        })
    },
  }

  /* ---- Create page hand-off ---------------------------------------------------- */

  /** Opens the create page pre-filled (the app's push to RoutesNames.createRoom). */
  function openCreate(p) {
    var q = new URLSearchParams()
    ;['name', 'type', 'magnet', 'videoUrl', 'streamSource', 'streamRef', 'category', 'imdbId', 'thumbnail'].forEach(function (k) {
      if (p[k]) q.set(k, p[k])
    })
    location.href = '/create?' + q.toString()
  }

  /**
   * "Create room" with no video yet (title pages): group, name and optional
   * password; the room opens empty and its host adds the video there.
   * `p` = { name, category, imdbId, thumbnail }.
   */
  function createEmpty(p) {
    var LAST_GROUP_KEY = 'wp_last_group_id'
    var s = sheet({ title: T('app.createRoom') })
    s.body.innerHTML = spinnerHtml()
    api('GET', '/api/groups')
      .then(function (data) {
        var groups = (data && data.groups) || []
        if (!groups.length) {
          s.body.innerHTML = emptyHtml(T('app.createGroupFirst'))
          return
        }
        var last = localStorage.getItem(LAST_GROUP_KEY)
        s.body.innerHTML =
          '<form class="cat-ask" novalidate>' +
          '<label class="field-label" for="ceGroup">' + esc(T('app.group')) + '</label>' +
          '<select class="field-input" id="ceGroup">' + groups.map(function (g) {
            return '<option value="' + g.id + '"' + (String(g.id) === last ? ' selected' : '') + '>' + esc(g.name) + '</option>'
          }).join('') + '</select>' +
          '<label class="field-label" for="ceName">' + esc(T('app.roomName')) + '</label>' +
          '<input class="field-input" id="ceName" maxlength="80" autocomplete="off" dir="auto" />' +
          '<label class="field-label" for="cePass">' + esc(T('app.password')) + '</label>' +
          '<input class="field-input" id="cePass" type="password" maxlength="64" autocomplete="new-password" placeholder="' + esc(T('app.passwordOptionalHint')) + '" />' +
          // Same choice as when a video is picked; `stream` stays for the room's life.
          (window.STREAM_ENABLED === false ? '' :
            '<label class="field-label" for="ceMode">' + esc(T('app.streamOrDownload')) + '</label>' +
            '<select class="field-input" id="ceMode">' +
            '<option value="stream">' + esc(T('app.streamAction')) + '</option>' +
            '<option value="download" selected>' + esc(T('app.downloadAction')) + '</option>' +
            '</select>') +
          '<p class="muted">' + esc(T('app.emptyRoomHint')) + '</p>' +
          '<div class="cat-ask-foot"><button class="btn" type="button" data-cancel>' + esc(T('app.cancel')) + '</button>' +
          '<button class="btn btn--primary" type="submit">' + esc(T('app.create')) + '</button></div></form>'
        var nameInput = s.body.querySelector('#ceName')
        nameInput.value = (p.name || '').slice(0, 80)
        nameInput.focus()
        s.body.querySelector('[data-cancel]').onclick = s.close
        var form = s.body.querySelector('form')
        form.onsubmit = function (e) {
          e.preventDefault()
          var name = nameInput.value.trim()
          var password = s.body.querySelector('#cePass').value
          var groupId = Number(s.body.querySelector('#ceGroup').value)
          var modeSel = s.body.querySelector('#ceMode')
          if (name.length < 2) return toast(T('web.errName'), 'error')
          if (password && password.length < 4) return toast(T('web.errPassword'), 'error')
          var btn = form.querySelector('[type=submit]')
          btn.disabled = true
          api('POST', '/api/rooms', {
            groupId: groupId,
            name: name,
            password: password || null,
            roomType: 'empty',
            videoMode: modeSel ? modeSel.value : null,
            category: p.category || null,
            imdbId: p.imdbId || null,
            thumbnail: p.thumbnail || null,
          })
            .then(function (data) {
              localStorage.setItem(LAST_GROUP_KEY, String(groupId))
              location.href = '/room/' + encodeURIComponent(data.room.slug)
            })
            .catch(function (err) {
              btn.disabled = false
              toast(window.errText(err), 'error')
            })
        }
      })
      .catch(function (err) {
        s.body.innerHTML = emptyHtml(window.errText(err))
      })
  }

  /* ---- Sheets (bottom sheets / dialogs) ---------------------------------------- */

  /**
   * A <dialog class="sheet"> built on the fly. `onClose` runs once when it is
   * dismissed (Esc, ✕, backdrop); the dialog then removes itself.
   */
  function sheet(opts) {
    var d = document.createElement('dialog')
    d.className = 'sheet cat-sheet' + (opts.wide ? ' cat-sheet--wide' : '')
    d.innerHTML =
      '<div class="sheet-head">' +
      '<button class="btn btn--small cat-back" type="button" hidden aria-label="' + esc(T('common.back')) + '" title="' + esc(T('common.back')) + '">' + icon(document.dir === 'rtl' ? 'arrow-right' : 'arrow-left') + '</button>' +
      '<div class="cat-sheet-titles"><h2></h2><p class="muted cat-sheet-sub"></p></div>' +
      '<button class="btn btn--small" type="button" data-close aria-label="' + esc(T('app.close')) + '" title="' + esc(T('app.close')) + '">' + icon('x') + '</button>' +
      '</div><div class="sheet-body"></div>'
    document.body.appendChild(d)
    var api_ = {
      el: d,
      body: d.querySelector('.sheet-body'),
      title: function (t, sub) {
        d.querySelector('h2').textContent = t || ''
        var s = d.querySelector('.cat-sheet-sub')
        s.textContent = sub || ''
        s.hidden = !sub
      },
      back: function (fn) {
        var b = d.querySelector('.cat-back')
        b.hidden = !fn
        b.onclick = fn || null
      },
      close: function () {
        if (d.open) d.close()
      },
    }
    var closed = false
    d.addEventListener('close', function () {
      if (closed) return
      closed = true
      d.remove()
      if (opts.onClose) opts.onClose()
    })
    d.querySelector('[data-close]').onclick = api_.close
    d.addEventListener('click', function (e) {
      if (e.target === d) api_.close()
    })
    api_.title(opts.title, opts.subtitle)
    d.showModal()
    return api_
  }

  function spinnerHtml() {
    return '<div class="spinner"></div>'
  }
  function emptyHtml(text) {
    return '<div class="empty"><p>' + esc(text) + '</p></div>'
  }

  /** Runs [task] behind a modal spinner; on error toasts [fallbackKey]'s text and resolves null. */
  function withLoading(task, fallbackKey) {
    var d = document.createElement('dialog')
    d.className = 'cat-loading'
    d.innerHTML = spinnerHtml()
    d.addEventListener('cancel', function (e) {
      e.preventDefault()
    })
    document.body.appendChild(d)
    d.showModal()
    return Promise.resolve()
      .then(task)
      .then(
        function (r) {
          d.close()
          d.remove()
          return r
        },
        function (err) {
          d.close()
          d.remove()
          var key = err && err.message
          var text = errKey(key)
          if (text === T('common.error') && fallbackKey) text = errKey(fallbackKey)
          toast(text, 'error')
          return null
        }
      )
  }

  /** Editable name prompt (topcinema / iwaatch `_askName`). Resolves the trimmed text or null. */
  function askName(title, hint, initial, goLabel) {
    return new Promise(function (resolve) {
      var done = false
      var s = sheet({
        title: title,
        onClose: function () {
          if (!done) resolve(null)
        },
      })
      s.body.innerHTML =
        '<form class="cat-ask"><p class="muted">' + esc(hint) + '</p>' +
        '<input class="input" autocomplete="off" dir="auto" />' +
        '<div class="cat-ask-foot"><button class="btn" type="button" data-cancel>' + esc(T('app.cancel')) + '</button>' +
        '<button class="btn btn--primary" type="submit">' + esc(goLabel) + '</button></div></form>'
      var input = s.body.querySelector('input')
      input.value = initial || ''
      input.focus()
      input.select()
      s.body.querySelector('[data-cancel]').onclick = s.close
      s.body.querySelector('form').onsubmit = function (e) {
        e.preventDefault()
        done = true
        resolve(input.value.trim())
        s.close()
      }
    })
  }

  /** A quality tile: badge + title + meta line (text, or { html } when it holds an icon). */
  function tileHtml(badge, title, meta, attrs, iconHtml) {
    return (
      '<button class="cat-tile" type="button" ' + attrs + '>' +
      '<span class="cat-badge">' + esc(badge) + '</span>' +
      '<span class="cat-tile-main"><span class="cat-tile-title">' + esc(title) + '</span>' +
      (meta ? '<span class="cat-tile-sub">' + (meta.html != null ? meta.html : esc(meta)) + '</span>' : '') +
      '</span><span class="cat-tile-icon">' + (iconHtml || icon('plus')) + '</span></button>'
    )
  }
  function headerHtml(text) {
    return '<h3 class="cat-group">' + esc(text) + '</h3>'
  }
  function episodeBtn(label, attrs, loading) {
    return (
      '<button class="cat-ep" type="button" ' + attrs + '>' +
      (loading ? '<span class="cat-mini-spin"></span>' : esc(label)) + '</button>'
    )
  }

  /**
   * Generic "choose a version" list. `items` = [{badge, title, meta, value}].
   * Resolves the chosen value, or null when dismissed.
   */
  function chooseFrom(heading, items, iconHtml) {
    return new Promise(function (resolve) {
      var picked = false
      var s = sheet({
        title: T('app.chooseQuality'),
        subtitle: heading,
        onClose: function () {
          if (!picked) resolve(null)
        },
      })
      s.body.innerHTML = items
        .map(function (it, i) {
          return tileHtml(it.badge, it.title, it.meta, 'data-i="' + i + '"', iconHtml)
        })
        .join('')
      s.body.addEventListener('click', function (e) {
        var b = e.target.closest('[data-i]')
        if (!b) return
        picked = true
        resolve(items[Number(b.getAttribute('data-i'))].value)
        s.close()
      })
    })
  }

  /* ---- Torrent source picker (source_picker_sheet.dart) ----------------------- */

  var QUALITY_ORDER = ['4K', '1080p', '720p', '480p', 'SD']
  var MAX_PER_QUALITY = 6
  var MAX_PACKS = 8

  function torrentMeta(t) {
    return { html: [esc(humanSize(t.sizeBytes)), esc(t.seeders) + ' ' + icon('arrow-up')].filter(Boolean).join('  ·  ') }
  }
  function qualityGroupsHtml(options, attrPrefix) {
    var byQ = {}
    options.forEach(function (t, i) {
      ;(byQ[t.quality] = byQ[t.quality] || []).push(i)
    })
    var html = ''
    QUALITY_ORDER.forEach(function (q) {
      var list = byQ[q]
      if (!list || !list.length) return
      html += headerHtml(q)
      list.slice(0, MAX_PER_QUALITY).forEach(function (i) {
        var t = options[i]
        html += tileHtml(q, t.name.replace(/\./g, ' '), torrentMeta(t), attrPrefix + '="' + i + '"')
      })
    })
    return html
  }

  /**
   * opts: { title, isSeries, torrents, episodes, resolveEpisode(season, ep) → Promise<options>,
   *         onSelected(magnet, roomName) }
   */
  function pickTorrent(opts) {
    var s = sheet({ title: T(opts.isSeries ? 'app.chooseEpisode' : 'app.chooseQuality'), subtitle: opts.title })
    if (!opts.isSeries) {
      var singles = opts.torrents.filter(function (t) {
        return !t.isPack
      })
      var packs = opts.torrents.filter(function (t) {
        return t.isPack
      })
      var html = qualityGroupsHtml(singles, 'data-single')
      if (packs.length) {
        html += headerHtml(T('app.collectionsPacks'))
        packs.slice(0, MAX_PACKS).forEach(function (t, i) {
          html += tileHtml(t.quality, t.name.replace(/\./g, ' '), torrentMeta(t), 'data-pack="' + i + '"')
        })
      }
      s.body.innerHTML = html || emptyHtml(T('app.torrentNotAvailable'))
      s.body.addEventListener('click', function (e) {
        var b = e.target.closest('[data-single],[data-pack]')
        if (!b) return
        var t = b.hasAttribute('data-single') ? singles[Number(b.getAttribute('data-single'))] : packs[Number(b.getAttribute('data-pack'))]
        s.close()
        opts.onSelected(t.magnet, opts.title + ' — ' + t.quality)
      })
      return
    }

    // Series — every episode, grouped by season (Cinemeta list first, else the torrents').
    var bySeason = {}
    if (opts.episodes && opts.episodes.length) {
      opts.episodes.forEach(function (e) {
        ;(bySeason[e.season] = bySeason[e.season] || []).push(e.episode)
      })
    } else {
      opts.torrents.forEach(function (t) {
        if (t.episode != null) (bySeason[t.season] = bySeason[t.season] || []).push(t.episode)
      })
    }
    var seasons = Object.keys(bySeason)
      .map(Number)
      .sort(function (a, b) {
        return a - b
      })
    var loadingEp = null
    function render() {
      if (!seasons.length) {
        s.body.innerHTML = headerHtml(T('app.torrentNotAvailable'))
        return
      }
      s.body.innerHTML = seasons
        .map(function (sn) {
          var eps = bySeason[sn]
            .filter(function (v, i, a) {
              return a.indexOf(v) === i
            })
            .sort(function (a, b) {
              return a - b
            })
          return (
            headerHtml(T('app.season') + ' ' + sn) +
            '<div class="cat-eps">' +
            eps
              .map(function (e) {
                var key = sn + 'x' + e
                return episodeBtn('E' + pad(e), 'data-ep="' + key + '"' + (loadingEp ? ' disabled' : ''), loadingEp === key)
              })
              .join('') +
            '</div>'
          )
        })
        .join('')
    }
    render()
    s.body.addEventListener('click', function (e) {
      var b = e.target.closest('[data-ep]')
      if (!b || loadingEp) return
      var parts = b.getAttribute('data-ep').split('x')
      var season = Number(parts[0])
      var episode = Number(parts[1])
      loadingEp = season + 'x' + episode
      render()
      Promise.resolve(opts.resolveEpisode(season, episode))
        .catch(function () {
          return []
        })
        .then(function (options) {
          loadingEp = null
          if (!s.el.isConnected) return
          render()
          if (!options || !options.length) {
            toast(T('app.torrentNotAvailable'))
            return
          }
          var label = opts.title + ' — S' + pad(season) + 'E' + pad(episode)
          chooseEpisodeQuality(label, options).then(function (chosen) {
            if (!chosen) return
            s.close()
            opts.onSelected(chosen.magnet, label)
          })
        })
    })
  }

  /** Quality dialog for one resolved episode — grouped by resolution, like a movie. */
  function chooseEpisodeQuality(label, options) {
    return new Promise(function (resolve) {
      var picked = false
      var d = sheet({
        title: T('app.chooseQuality'),
        subtitle: label,
        onClose: function () {
          if (!picked) resolve(null)
        },
      })
      d.body.innerHTML = qualityGroupsHtml(options, 'data-opt')
      d.body.addEventListener('click', function (e) {
        var b = e.target.closest('[data-opt]')
        if (!b) return
        picked = true
        resolve(options[Number(b.getAttribute('data-opt'))])
        d.close()
      })
    })
  }

  /* ---- Link sources (scripts managed in Admin → Sources) -------------------- */

  /*
   * Every source button on a title page comes from GET /api/sources; each call
   * runs that source's script on the server. A source declares how it is
   * used (kind magnet → the torrent picker; askName → editable name first;
   * acceptsLink → the name box also takes a pasted page link; hasEpisodes →
   * seasons/episodes for series), so nothing here names a source.
   */
  var listCache = {}
  var sources = {
    list: function (type) {
      if (!listCache[type]) {
        listCache[type] = api('GET', '/api/sources?type=' + encodeURIComponent(type) + '&lang=' + encodeURIComponent(window.LANG || 'en')).then(
          function (d) {
            return d.sources || []
          },
          function (err) {
            delete listCache[type]
            throw err
          }
        )
      }
      return listCache[type]
    },
    // Each result remembers how it was found (`_via`), so a Stream room can
    // ask the server to run the same step again for a fresh link.
    find: function (key, q) {
      return api('POST', '/api/sources/' + encodeURIComponent(key) + '/find', q).then(function (d) {
        return tagVia(d.results || [], key, 'find', q)
      })
    },
    episodes: function (key, q) {
      return api('POST', '/api/sources/' + encodeURIComponent(key) + '/episodes', q).then(function (d) {
        if (d && d.results) tagVia(d.results, key, 'episodes', q)
        return d
      })
    },
    resolve: function (key, ref) {
      return api('POST', '/api/sources/' + encodeURIComponent(key) + '/resolve', { ref: ref }).then(function (d) {
        return tagVia(d.results || [], key, 'resolve', ref)
      })
    },
  }
  function tagVia(list, key, op, input) {
    list.forEach(function (r) {
      r._via = { key: key, op: op, input: input }
    })
    return list
  }

  /** The ref a Stream room stores: the step that found [r] + which result it was. */
  function streamRefOf(r) {
    if (!r || !r._via) return null
    var ref = JSON.stringify({ op: r._via.op, input: r._via.input, label: r.label, quality: r.quality || null })
    return ref.length <= 4096 ? { source: r._via.key, ref: ref } : null
  }

  /**
   * A playable (mp4 / hls) result: Stream (played from the site) or Download
   * (saved on the server). Resolves 'stream' | 'download', or null if closed.
   * Without Stream rooms (admin off), resolves 'download' at once.
   */
  function askStreamOrDownload(r) {
    if (!r || r.kind === 'magnet' || window.STREAM_ENABLED === false) return Promise.resolve('download')
    return new Promise(function (resolve) {
      var picked = false
      var s = sheet({
        title: T('app.streamOrDownload'),
        subtitle: r.label,
        onClose: function () {
          if (!picked) resolve(null)
        },
      })
      s.body.innerHTML =
        '<p class="muted">' + esc(T('app.streamOrDownloadHint')) + '</p>' +
        '<div class="list card">' +
        '<button class="list-row cat-row" type="button" data-how="stream"><span>' + icon('globe') + '</span><span class="list-row-main">' + esc(T('app.streamAction')) + '</span></button>' +
        '<button class="list-row cat-row" type="button" data-how="download"><span>' + icon('download') + '</span><span class="list-row-main">' + esc(T('app.downloadAction')) + '</span></button>' +
        '</div>'
      s.body.addEventListener('click', function (e) {
        var b = e.target.closest('[data-how]')
        if (!b) return
        picked = true
        resolve(b.getAttribute('data-how'))
        s.close()
      })
    })
  }

  function slugify(s) {
    return String(s)
      .toLowerCase()
      .replace(/['’`]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  }
  function looksLikeLink(s) {
    var v = String(s || '').trim()
    return v.indexOf(' ') < 0 && (/^https?:\/\//i.test(v) || /^[\w-]+(\.[\w-]+)+\//.test(v))
  }
  function sourceErr(err) {
    var key = (err && err.message) || 'source_unavailable'
    return errKey(key) === T('common.error') ? errKey('source_unavailable') : errKey(key)
  }

  /** `(1.8GB)` / `(350MB)`: kept left-to-right so it stays put in Arabic text. */
  function sizeTag(bytes) {
    if (!(bytes > 0)) return ''
    var gb = bytes / 1073741824
    var text = gb >= 1 ? gb.toFixed(1).replace(/\.0$/, '') + 'GB' : bytes >= 1048576 ? Math.round(bytes / 1048576) + 'MB' : Math.max(1, Math.round(bytes / 1024)) + 'KB'
    return '\u2066(' + text + ')\u2069'
  }
  /** The label without a size written in it, then the size in brackets. */
  function resultTitle(r) {
    var clean = String(r.label || '').replace(/\s*[,،·|-]?\s*\(?\d+(?:\.\d+)?\s*(?:GB|MB|KB)\)?/gi, '').trim()
    var tag = sizeTag(r.size)
    return tag ? clean + ' ' + tag : clean
  }

  /** A result tile: quality badge, label + size, kind line. */
  function resultBadge(r) {
    var m = /\d{3,4}p|4K/i.exec((r.quality || '') + ' ' + (r.label || ''))
    return m ? m[0] : r.kind === 'hls' ? 'HLS' : 'MP4'
  }
  function resultMeta(r) {
    return [r.kind === 'hls' ? 'HLS' : null, r.url ? null : T('app.sourceMoreSteps')]
      .filter(Boolean)
      .join('  ·  ')
  }
  function resultTiles(list) {
    return list
      .map(function (r, i) {
        return tileHtml(resultBadge(r), resultTitle(r), resultMeta(r), 'data-result="' + i + '"', icon(r.url ? 'download' : 'chevron-' + (document.dir === 'rtl' ? 'left' : 'right')))
      })
      .join('')
  }

  /** Mirror choice when the admin listed several urls for a source. */
  function pickMirror(sites) {
    if (!sites || sites.length < 2) return Promise.resolve(sites && sites[0] ? sites[0].url : null)
    return new Promise(function (resolve) {
      var picked = false
      var s = sheet({
        title: T('app.sourceChooseMirror'),
        onClose: function () {
          if (!picked) resolve(undefined)
        },
      })
      s.body.innerHTML =
        '<div class="list card">' +
        sites
          .map(function (h, i) {
            return (
              '<button class="list-row cat-row" type="button" data-h="' + i + '"><span>' + icon('link') + '</span><span class="list-row-main">' +
              esc(h.label || T('app.sourceMirror') + ' ' + (i + 1)) + '</span><span>' + icon(document.dir === 'rtl' ? 'chevron-left' : 'chevron-right') + '</span></button>'
            )
          })
          .join('') +
        '</div>'
      s.body.addEventListener('click', function (e) {
        var b = e.target.closest('[data-h]')
        if (!b) return
        picked = true
        resolve(sites[Number(b.getAttribute('data-h'))].url)
        s.close()
      })
    })
  }

  /**
   * Results → the user picks one. A result without `url` has a `ref` that
   * needs another resolve (e.g. a server → its qualities), so the sheet walks
   * down until a playable link is picked. Resolves { result, roomName } or null.
   */
  function chooseResult(src, heading, list) {
    return new Promise(function (resolve) {
      var done = false
      var stack = [list]
      var busy = false
      var s = sheet({
        title: T('app.chooseQuality'),
        subtitle: heading,
        onClose: function () {
          if (!done) resolve(null)
        },
      })
      function render() {
        var cur = stack[stack.length - 1]
        s.back(stack.length > 1 && !busy ? back : null)
        if (busy) return (s.body.innerHTML = spinnerHtml())
        s.body.innerHTML = cur.length ? resultTiles(cur) : emptyHtml(T('app.sourceNotFound'))
      }
      function back() {
        stack.pop()
        render()
      }
      render()
      s.body.addEventListener('click', function (e) {
        var b = e.target.closest('[data-result]')
        if (!b || busy) return
        var r = stack[stack.length - 1][Number(b.getAttribute('data-result'))]
        if (r.url) {
          done = true
          resolve({ result: r, roomName: heading })
          return s.close()
        }
        busy = true
        render()
        sources.resolve(src.key, r.ref).then(
          function (next) {
            busy = false
            if (!s.el.isConnected) return
            if (next.length === 1 && next[0].url) {
              done = true
              resolve({ result: next[0], roomName: heading })
              return s.close()
            }
            stack.push(next)
            render()
          },
          function (err) {
            busy = false
            render()
            toast(sourceErr(err), 'error')
          }
        )
      })
    })
  }

  /** Seasons → episodes → qualities for a source with `episodes`. Resolves { result, roomName } or null. */
  function sourceEpisodesSheet(src, o) {
    return new Promise(function (resolve) {
      var done = false
      var st = { step: 'seasons', seasons: [], episodes: [], results: [], season: null, episode: null, loading: true, error: null }
      var s = sheet({
        title: T('app.chooseSeason'),
        subtitle: o.title,
        onClose: function () {
          if (!done) resolve(null)
        },
      })
      function label() {
        if (!st.episode) return ''
        var n = st.season ? st.season.number : 0
        return n > 0 ? 'S' + pad(n) + 'E' + pad(st.episode.number) : 'E' + pad(st.episode.number)
      }
      function canGoBack() {
        return st.step === 'qualities' || (st.step === 'episodes' && st.seasons.length > 1)
      }
      function render() {
        var heading = st.step === 'seasons' ? 'app.chooseSeason' : st.step === 'episodes' ? 'app.chooseEpisode' : 'app.chooseQuality'
        var crumbs = [o.title]
        if (st.step !== 'seasons' && st.season) crumbs.push(st.season.title || T('app.season') + ' ' + st.season.number)
        if (st.step === 'qualities' && st.episode) crumbs.push(label())
        s.title(T(heading), crumbs.join('  ›  '))
        s.back(canGoBack() && !st.loading ? back : null)
        if (st.loading) return (s.body.innerHTML = spinnerHtml())
        if (st.error) return (s.body.innerHTML = emptyHtml(st.error))
        if (st.step === 'seasons') {
          s.body.innerHTML =
            '<div class="list card">' +
            st.seasons
              .map(function (x, i) {
                return '<button class="list-row cat-row" type="button" data-season="' + i + '"><span>' + icon('tv') + '</span><span class="list-row-main">' +
                  esc(T('app.season') + ' ' + x.number) + '</span><span>' + icon(document.dir === 'rtl' ? 'chevron-left' : 'chevron-right') + '</span></button>'
              })
              .join('') +
            '</div>'
        } else if (st.step === 'episodes') {
          if (!st.episodes.length) return (s.body.innerHTML = emptyHtml(T('app.sourceNotFound')))
          s.body.innerHTML =
            '<div class="cat-eps">' +
            st.episodes
              .map(function (x, i) {
                return episodeBtn('E' + pad(x.number), 'data-episode="' + i + '"')
              })
              .join('') +
            '</div>'
        } else {
          s.body.innerHTML = st.results.length ? resultTiles(st.results) : emptyHtml(T('app.sourceNotFound'))
        }
      }
      function fail(err) {
        st.loading = false
        st.error = sourceErr(err)
        render()
      }
      function back() {
        st.error = null
        if (st.step === 'qualities') st.step = 'episodes'
        else if (st.step === 'episodes' && st.seasons.length > 1) st.step = 'seasons'
        render()
      }
      function finish(r) {
        done = true
        var l = label()
        resolve({ result: r, roomName: l ? o.title + ' — ' + l : o.title })
        s.close()
      }
      function showResults(list) {
        st.loading = false
        st.results = list
        render()
      }
      render()
      sources.episodes(src.key, o.query).then(function (d) {
        if (d.results) {
          // The input pointed at one episode / movie: straight to its qualities.
          done = true
          s.close()
          return chooseResult(src, d.name || o.title, d.results).then(resolve)
        }
        st.loading = false
        st.seasons = d.seasons || []
        st.episodes = d.episodes || []
        st.season =
          st.seasons.filter(function (x) {
            return x.number === d.season
          })[0] ||
          st.seasons[0] ||
          null
        st.step = st.seasons.length > 1 ? 'seasons' : 'episodes'
        if (!st.seasons.length && !st.episodes.length) st.error = T('app.sourceNotFound')
        render()
      }, fail)

      s.body.addEventListener('click', function (e) {
        var b = e.target.closest('[data-season],[data-episode],[data-result]')
        if (!b || st.loading) return
        if (b.hasAttribute('data-season')) {
          var season = st.seasons[Number(b.getAttribute('data-season'))]
          var same = st.season === season && st.episodes.length
          st.season = season
          st.step = 'episodes'
          st.error = null
          if (season.episodes) st.episodes = season.episodes
          else if (!same) {
            st.loading = true
            render()
            return sources.episodes(src.key, Object.assign({}, o.query, { seasonRef: season.ref })).then(function (d) {
              st.loading = false
              st.episodes = d.episodes || []
              render()
            }, fail)
          }
          render()
        } else if (b.hasAttribute('data-episode')) {
          st.episode = st.episodes[Number(b.getAttribute('data-episode'))]
          st.step = 'qualities'
          st.loading = true
          st.error = null
          render()
          sources.resolve(src.key, st.episode.ref).then(showResults, fail)
        } else {
          var r = st.results[Number(b.getAttribute('data-result'))]
          if (r.url) return finish(r)
          st.loading = true
          render()
          sources.resolve(src.key, r.ref).then(function (next) {
            if (next.length === 1 && next[0].url) return finish(next[0])
            showResults(next)
          }, fail)
        }
      })
    })
  }

  /** Magnet results → the torrent picker's options. */
  function magnetOptions(results) {
    return results
      .filter(function (r) {
        return r.kind === 'magnet' && r.url
      })
      .map(function (r) {
        var x = r.extra || {}
        return {
          name: x.name || r.label,
          infoHash: x.infoHash || '',
          magnet: r.url,
          seeders: Number(x.seeders) || 0,
          leechers: Number(x.leechers) || 0,
          sizeBytes: r.size || Number(x.size) || 0,
          season: x.season == null ? null : Number(x.season),
          episode: x.episode == null ? null : Number(x.episode),
          quality: r.quality || 'SD',
          isPack: !!x.isPack,
        }
      })
  }

  /** The base query sent to a source for this title. */
  function titleQuery(opts, extra) {
    return Object.assign(
      { name: opts.title, title: opts.title, year: opts.year || null, imdbId: opts.imdbId || null, type: opts.isSeries ? 'series' : 'movie' },
      extra || {}
    )
  }

  /** Runs a magnet source's find (used to preload the button state). */
  function findMagnets(src, opts, extra) {
    return sources.find(src.key, titleQuery(opts, extra)).then(magnetOptions)
  }

  /**
   * One button press. opts: { title, year, isSeries, category, imdbId, poster,
   * episodes (Cinemeta, for magnet series), preloaded (magnet options),
   * onPicked(result, roomName) — default: open the create page }.
   */
  function pickSource(src, opts) {
    var onPicked =
      opts.onPicked ||
      function (r, roomName) {
        askStreamOrDownload(r).then(function (how) {
          if (!how) return
          var sr = how === 'stream' ? streamRefOf(r) : null
          openCreate({
            name: roomName,
            type: r.kind === 'magnet' ? 'torrent' : how,
            magnet: r.kind === 'magnet' ? r.url : null,
            videoUrl: r.kind === 'magnet' ? null : r.url,
            streamSource: sr ? sr.source : null,
            streamRef: sr ? sr.ref : null,
            category: opts.category,
            imdbId: opts.imdbId,
            thumbnail: opts.poster,
          })
        })
      }

    if (src.kind === 'magnet') {
      var listP = opts.preloaded ? Promise.resolve(opts.preloaded) : withLoading(function () {
        return findMagnets(src, opts)
      }, 'source_unavailable')
      return listP.then(function (list) {
        if (!list) return
        pickTorrent({
          title: opts.title,
          isSeries: opts.isSeries,
          torrents: list,
          episodes: opts.episodes || [],
          resolveEpisode: function (season, episode) {
            var bulk = torrents.episodeMatches(list, season, episode)
            if (bulk.length) return Promise.resolve(bulk)
            return findMagnets(src, opts, { season: season, episode: episode, imdbId: null }).then(
              function (more) {
                return torrents.episodeMatches(more, season, episode)
              },
              function () {
                return []
              }
            )
          },
          onSelected: function (magnet, roomName) {
            onPicked({ kind: 'magnet', url: magnet }, roomName)
          },
        })
      })
    }

    var nameP = src.askName
      ? askName(src.label, T(src.acceptsLink ? 'app.sourceNameOrLinkHint' : 'app.sourceNameHint'), slugify(opts.title), T('app.sourceFind'))
      : Promise.resolve(opts.title)
    return nameP.then(function (input) {
      if (!input) return
      var link = src.acceptsLink && looksLikeLink(input) ? input.trim() : null
      return pickMirror(link ? null : src.sites).then(function (site) {
        if (site === undefined) return
        var q = titleQuery(opts, { name: link ? opts.title : input, link: link, site: site })
        var choiceP
        if (src.hasEpisodes && (opts.isSeries || link)) {
          choiceP = sourceEpisodesSheet(src, { title: opts.title, query: q })
        } else {
          choiceP = withLoading(function () {
            return sources.find(src.key, q).then(function (list) {
              if (!list.length) throw new Error('source_not_found')
              return list
            })
          }, 'source_unavailable').then(function (list) {
            if (!list) return null
            if (list.length === 1 && list[0].url) return { result: list[0], roomName: opts.title }
            return chooseResult(src, opts.title, list)
          })
        }
        return choiceP.then(function (choice) {
          if (choice) onPicked(choice.result, choice.roomName)
        })
      })
    })
  }

  /* ---- Cinema pickers (cinema_series_sheet / cinema_server_sheet) ------------- */

  var GOOD_HOSTS = ['uqload', 'vidtube', 'updown', 'vidspeed', 'mp4plus', 'anafast', 'egybestvid', 'filemoon', 'streamwish', 'mwdy']
  var HARD_HOSTS = ['fasel', 'topcinemaa', 'filelions', 'earnvids', 'reviewrate']

  /** Most reliable first; de-duplicated by link; stable within a tier. */
  function orderServers(servers) {
    var seen = {}
    var unique = servers.filter(function (s) {
      if (seen[s.link]) return false
      seen[s.link] = 1
      return true
    })
    function host(link) {
      try {
        return new URL(link).hostname
      } catch (e) {
        return ''
      }
    }
    function score(s) {
      if (s.isDirect) return 0
      var h = host(s.link)
      var has = function (l) {
        return l.some(function (x) {
          return h.indexOf(x) >= 0
        })
      }
      if (has(GOOD_HOSTS)) return 1
      if (has(HARD_HOSTS)) return 4
      if (s.supportedHosts) return 2
      return 3
    }
    return unique
      .map(function (s, i) {
        return [i, s]
      })
      .sort(function (a, b) {
        return score(a[1]) - score(b[1]) || a[0] - b[0]
      })
      .map(function (e) {
        return e[1]
      })
  }

  /** opts: { roomName, servers, kind ('movie'|'season'), id, isSeries, imdbId, poster } */
  function pickCinemaServer(opts) {
    var servers = orderServers(opts.servers)
    var resolving = null
    var s = sheet({ title: T('app.cinemaChooseServer'), subtitle: opts.roomName })
    function render() {
      if (!servers.length) return (s.body.innerHTML = emptyHtml(T('app.cinemaNoServers')))
      s.body.innerHTML = servers
        .map(function (sv, i) {
          var badge = sv.qualityLabel || (sv.isDirect ? 'MP4' : 'HD')
          var sub = [T(sv.isDirect ? 'app.cinemaDirectFile' : 'app.cinemaStreamHost'), sv.hls ? 'HLS' : null].filter(Boolean).join('  ·  ')
          var tileIcon = resolving === i ? '<span class="cat-mini-spin"></span>' : icon('download')
          return tileHtml(badge, (sv.name || '').trim() || 'Server', sub, 'data-server="' + i + '"' + (resolving != null ? ' disabled' : ''), tileIcon)
        })
        .join('')
    }
    render()
    s.body.addEventListener('click', function (e) {
      var b = e.target.closest('[data-server]')
      if (!b || resolving != null) return
      var i = Number(b.getAttribute('data-server'))
      resolving = i
      render()
      cinema
        .resolve(opts.kind, opts.id, servers[i])
        .catch(function () {
          return null
        })
        .then(function (streams) {
          resolving = null
          if (!s.el.isConnected) return
          render()
          if (!streams || !streams.length) return toast(T('app.cinemaResolveFailed'), 'error')
          var chosenP =
            streams.length === 1
              ? Promise.resolve(streams[0])
              : chooseFrom(
                  opts.roomName,
                  streams.map(function (x) {
                    return { badge: x.qualityLabel, title: x.qualityLabel, meta: x.isHls ? 'HLS' : '', value: x }
                  }),
                  icon('download')
                )
          chosenP.then(function (chosen) {
            if (!chosen) return
            s.close()
            openCreate({
              name: opts.roomName,
              type: 'download',
              videoUrl: chosen.url,
              category: opts.isSeries ? 'series' : 'movies',
              imdbId: opts.imdbId,
              thumbnail: opts.poster,
            })
          })
        })
    })
  }

  /** Season → episode drill-down. Resolves { episode, seasonId, roomName } or null. */
  function pickCinemaEpisode(title, seasons) {
    return new Promise(function (resolve) {
      var done = false
      var st = { step: 'seasons', season: null, episodes: [], loading: false, error: null }
      var s = sheet({
        title: T('app.chooseSeason'),
        subtitle: title,
        onClose: function () {
          if (!done) resolve(null)
        },
      })
      function render() {
        var crumbs = [title]
        if (st.step === 'episodes' && st.season && st.season.number > 0) crumbs.push(T('app.season') + ' ' + st.season.number)
        s.title(T(st.step === 'seasons' ? 'app.chooseSeason' : 'app.chooseEpisode'), crumbs.join('  ›  '))
        s.back(st.step === 'episodes' && seasons.length > 1 && !st.loading ? back : null)
        if (st.loading) return (s.body.innerHTML = spinnerHtml())
        if (st.error) return (s.body.innerHTML = emptyHtml(errKey(st.error)))
        if (st.step === 'seasons') {
          if (!seasons.length) return (s.body.innerHTML = emptyHtml(T('app.cinemaNoServers')))
          s.body.innerHTML =
            '<div class="list card">' +
            seasons
              .map(function (x, i) {
                return '<button class="list-row cat-row" type="button" data-season="' + i + '"><span>' + icon('tv') + '</span><span class="list-row-main">' +
                  esc(x.name || T('app.season') + ' ' + x.number) + '</span><span>' + icon(document.dir === 'rtl' ? 'chevron-left' : 'chevron-right') + '</span></button>'
              })
              .join('') +
            '</div>'
        } else {
          if (!st.episodes.length) return (s.body.innerHTML = emptyHtml(T('app.cinemaNoServers')))
          s.body.innerHTML =
            '<div class="cat-eps">' +
            st.episodes
              .map(function (x, i) {
                return episodeBtn('E' + pad(x.number), 'data-episode="' + i + '"')
              })
              .join('') +
            '</div>'
        }
      }
      function back() {
        st.error = null
        st.step = 'seasons'
        render()
      }
      function load(season) {
        st.season = season
        st.step = 'episodes'
        st.loading = true
        st.error = null
        render()
        cinema.season(season.id).then(
          function (eps) {
            st.loading = false
            st.episodes = eps
            st.error = eps.length ? null : 'cinema_no_episodes'
            render()
          },
          function (err) {
            st.loading = false
            st.error = (err && err.message) || 'cinema_unavailable'
            render()
          }
        )
      }
      if (seasons.length <= 1 && seasons[0]) load(seasons[0])
      else render()
      s.body.addEventListener('click', function (e) {
        var b = e.target.closest('[data-season],[data-episode]')
        if (!b || st.loading) return
        if (b.hasAttribute('data-season')) return load(seasons[Number(b.getAttribute('data-season'))])
        var ep = st.episodes[Number(b.getAttribute('data-episode'))]
        var n = st.season ? st.season.number : 0
        var label = n > 0 ? 'S' + pad(n) + 'E' + pad(ep.number) : 'E' + pad(ep.number)
        done = true
        resolve({ episode: ep, seasonId: st.season.id, roomName: title + ' — ' + label })
        s.close()
      })
    })
  }

  /* ---- Favorites (CatalogFavoritesCubit + favorite_groups_sheet) --------------- */

  var favs = {
    entries: [], // [{ item, groupId }]
    groups: [],
    loaded: false,
    listeners: [],
    onChange: function (fn) {
      favs.listeners.push(fn)
    },
    emit: function () {
      favs.listeners.forEach(function (fn) {
        fn()
      })
    },
    load: function () {
      return Promise.all([api('GET', '/api/favorites'), api('GET', '/api/groups')]).then(function (r) {
        favs.entries = (r[0].favorites || []).map(function (f) {
          var item = fromJson(Object.assign({ id: f.mediaId, type: f.mediaType }, f.media || {}))
          return { item: item, groupId: f.groupId }
        })
        favs.groups = r[1].groups || []
        favs.loaded = true
        favs.emit()
      })
    },
    /** Distinct titles, most recently saved first. */
    items: function () {
      var seen = {}
      var out = []
      favs.entries.forEach(function (e) {
        if (seen[e.item.id]) return
        seen[e.item.id] = 1
        out.push(e.item)
      })
      return out
    },
    isFav: function (id) {
      return favs.entries.some(function (e) {
        return e.item.id === id
      })
    },
    isIn: function (id, groupId) {
      return favs.entries.some(function (e) {
        return e.item.id === id && e.groupId === groupId
      })
    },
    groupIdsOf: function (id) {
      var out = []
      favs.entries.forEach(function (e) {
        if (e.item.id === id && e.groupId != null && out.indexOf(e.groupId) < 0) out.push(e.groupId)
      })
      return out
    },
    groupName: function (id) {
      var g = favs.groups.filter(function (x) {
        return x.id === id
      })[0]
      return g ? g.name : null
    },
    /** Optimistic save/remove in one group; rolled back if the server refuses. */
    setIn: function (item, groupId, saved) {
      if (!item.id || favs.isIn(item.id, groupId) === saved) return Promise.resolve()
      var previous = favs.entries.slice()
      favs.entries = saved
        ? [{ item: item, groupId: groupId }].concat(previous)
        : previous.filter(function (e) {
            return !(e.item.id === item.id && e.groupId === groupId)
          })
      favs.emit()
      var req = saved
        ? api('POST', '/api/favorites', { groupId: groupId, mediaId: item.id, mediaType: item.type === 'series' ? 'series' : 'movie', media: toJson(item) })
        : api('DELETE', '/api/favorites/' + encodeURIComponent(item.id) + '?groupId=' + groupId)
      return req.catch(function (err) {
        favs.entries = previous
        favs.emit()
        toast(T('app.errorRequestFailed'), 'error')
        throw err
      })
    },
    /** The heart: one group → toggle there; several → a checkbox per group. */
    toggle: function (item) {
      var ready = favs.loaded ? Promise.resolve() : favs.load()
      ready.then(function () {
        if (!favs.groups.length) return toast(T('app.createGroupFirst'))
        if (favs.groups.length === 1) {
          var g = favs.groups[0].id
          return favs.setIn(item, g, !favs.isIn(item.id, g)).catch(function () {})
        }
        groupsSheet(item)
      }, function (err) {
        toast(errText(err), 'error')
      })
    },
  }

  function groupsSheet(item) {
    var s = sheet({ title: T('app.saveToGroups'), subtitle: item.name })
    function render() {
      s.body.innerHTML =
        '<div class="list card">' +
        favs.groups
          .map(function (g) {
            var on = favs.isIn(item.id, g.id)
            return (
              '<label class="list-row cat-check"><span>' + icon(g.memberCount > 1 ? 'users' : 'user') + '</span>' +
              '<span class="list-row-main">' + esc(g.name) + '</span>' +
              '<input type="checkbox" data-group="' + g.id + '"' + (on ? ' checked' : '') + ' /></label>'
            )
          })
          .join('') +
        '</div>'
    }
    render()
    s.body.addEventListener('change', function (e) {
      var box = e.target.closest('[data-group]')
      if (!box) return
      favs.setIn(item, Number(box.getAttribute('data-group')), box.checked).catch(function () {}).then(render)
    })
  }

  /* ---- Poster card (poster_card.dart + source_badge.dart) ---------------------- */

  function sourceBadge(source) {
    return source === 'egybest'
      ? '<span class="pc-src pc-src--cinema">' + icon('play') + ' ' + esc(T('app.cinemaTab')) + '</span>'
      : '<span class="pc-src pc-src--imdb">IMDb</span>'
  }

  /** extraHtml goes under the card (Favorites: the group names). */
  function posterCard(item, extraHtml) {
    var on = favs.isFav(item.id)
    var key = item.source + ':' + item.id
    return (
      '<div class="pc-wrap" data-key="' + esc(key) + '">' +
      '<a class="pc" href="' + titleUrl(item) + '" data-open="' + esc(key) + '">' +
      '<span class="pc-img">' +
      (item.poster
        ? '<img src="' + esc(item.poster) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />'
        : '') +
      '<span class="pc-fallback">' + icon(item.type === 'series' ? 'tv' : 'film') + '</span>' +
      (item.imdbRating ? '<span class="pc-rating">' + icon('star', 'icon--fill') + ' ' + esc(item.imdbRating) + '</span>' : '') +
      '<button class="pc-heart' + (on ? ' is-on' : '') + '" type="button" data-heart="' + esc(key) + '" aria-label="' +
      esc(T(on ? 'browse.removeFavorite' : 'browse.saveFavorite')) + '" title="' + esc(T(on ? 'browse.removeFavorite' : 'browse.saveFavorite')) + '">' + icon('heart', on ? 'icon--fill' : '') + '</button>' +
      sourceBadge(item.source) +
      '</span>' +
      '<span class="pc-body"><span class="pc-name" dir="auto">' + esc(item.name) + '</span>' +
      (item.releaseInfo ? '<span class="pc-year" dir="auto">' + esc(item.releaseInfo) + '</span>' : '') +
      '</span></a>' +
      (extraHtml || '') +
      '</div>'
    )
  }

  /** Wires heart clicks + remembers the opened tile, for a grid whose items live in getItems(). */
  function bindGrid(grid, findItem) {
    grid.addEventListener('click', function (e) {
      var heart = e.target.closest('[data-heart]')
      if (heart) {
        e.preventDefault()
        e.stopPropagation()
        var it = findItem(heart.getAttribute('data-heart'))
        if (it) favs.toggle(it)
        return
      }
      var open = e.target.closest('[data-open]')
      if (open) {
        var item = findItem(open.getAttribute('data-open'))
        if (item) rememberItem(item)
      }
    })
  }
  /** Refreshes every heart in [root] after a favorites change. */
  function refreshHearts(root) {
    root.querySelectorAll('[data-heart]').forEach(function (b) {
      var id = b.getAttribute('data-heart').split(':').slice(1).join(':')
      var on = favs.isFav(id)
      b.classList.toggle('is-on', on)
      b.innerHTML = icon('heart', on ? 'icon--fill' : '')
      b.setAttribute('aria-label', T(on ? 'browse.removeFavorite' : 'browse.saveFavorite'))
      b.title = T(on ? 'browse.removeFavorite' : 'browse.saveFavorite')
    })
  }

  function skeletonGrid(n) {
    var out = ''
    for (var i = 0; i < (n || 12); i++) out += '<div class="pc-skel"><span></span><i></i><i></i></div>'
    return out
  }

  window.Catalog = {
    cinemeta: cinemeta,
    cinema: cinema,
    cinemaToCatalog: cinemaToCatalog,
    genres: genres,
    torrents: torrents,
    favs: favs,
    posterCard: posterCard,
    bindGrid: bindGrid,
    refreshHearts: refreshHearts,
    skeletonGrid: skeletonGrid,
    recallItem: recallItem,
    rememberItem: rememberItem,
    titleUrl: titleUrl,
    shuffle: shuffle,
    pad: pad,
    errKey: errKey,
    openCreate: openCreate,
    sources: sources,
    pickSource: pickSource,
    createEmpty: createEmpty,
    askStreamOrDownload: askStreamOrDownload,
    streamRefOf: streamRefOf,
    findMagnets: findMagnets,
    pickCinemaServer: pickCinemaServer,
    pickCinemaEpisode: pickCinemaEpisode,
  }
})()
