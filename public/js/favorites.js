/*
 * Favorites page — the app's FavoritesPage / FavoritesGrid: the saved titles
 * of every group I belong to, a title saved in several groups shown once with
 * its group names under it, a source filter (All / IMDB / Cinema) when both
 * catalogues are present, and the poster heart to save / remove per group.
 */
;(function () {
  'use strict'

  var page = document.getElementById('favoritesPage')
  if (!page) return
  var C = window.Catalog
  var grid = document.getElementById('favGrid')
  var statusBox = document.getElementById('favStatus')
  var filterBox = document.getElementById('favFilter')
  var status = 'loading'
  var errorKey = null
  var source = ''

  function byKey(k) {
    var items = C.favs.items()
    for (var i = 0; i < items.length; i++) if (items[i].source + ':' + items[i].id === k) return items[i]
    return null
  }

  function render() {
    statusBox.innerHTML = ''
    var all = C.favs.items()
    if (status === 'loading' && !all.length) {
      filterBox.hidden = true
      grid.innerHTML = C.skeletonGrid(8)
      return
    }
    if (status === 'failure' && !all.length) {
      filterBox.hidden = true
      grid.innerHTML = ''
      statusBox.innerHTML =
        '<div class="empty"><h2>' + icon('cloud') + ' ' + esc(T('app.errorUnknown')) + '</h2><p>' + esc(C.errKey(errorKey)) +
        '</p><button class="btn" type="button" data-retry>' + esc(T('app.retry')) + '</button></div>'
      return
    }
    if (!all.length) {
      filterBox.hidden = true
      grid.innerHTML = ''
      statusBox.innerHTML = '<div class="empty"><h2>' + icon('heart') + ' ' + esc(T('app.favoritesEmpty')) + '</h2></div>'
      return
    }
    var hasEgy = all.some(function (i) {
      return i.source === 'egybest'
    })
    var hasCm = all.some(function (i) {
      return i.source !== 'egybest'
    })
    filterBox.hidden = !(hasEgy && hasCm)
    if (filterBox.hidden) source = ''
    filterBox.querySelectorAll('[data-source]').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-source') === source)
    })
    var items = source
      ? all.filter(function (i) {
          return source === 'egybest' ? i.source === 'egybest' : i.source !== 'egybest'
        })
      : all
    grid.innerHTML = items
      .map(function (i) {
        var names = C.favs
          .groupIdsOf(i.id)
          .map(C.favs.groupName)
          .filter(Boolean)
          .join(' · ')
        return C.posterCard(i, '<span class="pc-groups" title="' + esc(names) + '">' + icon('users') + ' <span dir="auto">' + esc(names) + '</span></span>')
      })
      .join('')
  }

  function load() {
    status = 'loading'
    errorKey = null
    render()
    C.favs.load().then(
      function () {
        status = 'success'
        render()
      },
      function (err) {
        status = 'failure'
        errorKey = (err && err.message) || 'error_unknown'
        render()
      }
    )
  }

  filterBox.addEventListener('click', function (e) {
    var b = e.target.closest('[data-source]')
    if (!b) return
    source = b.getAttribute('data-source')
    render()
  })
  statusBox.addEventListener('click', function (e) {
    if (e.target.closest('[data-retry]')) load()
  })
  C.bindGrid(grid, byKey)
  C.favs.onChange(function () {
    if (status !== 'loading') render()
  })
  load()
})()
