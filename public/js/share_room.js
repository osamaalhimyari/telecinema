/*
 * Copy-room share link page (/r/:token): shows the shared room, lets the
 * signed-in user pick one of their groups (last used one preselected) and
 * creates their own copy of the room there, then opens it.
 */
;(function () {
  'use strict'

  var page = document.getElementById('sharePage')
  if (!page) return
  var token = page.getAttribute('data-token')
  var select = document.getElementById('shareGroup')
  var btn = document.getElementById('shareCopyBtn')
  var noGroups = document.getElementById('shareNoGroups')
  var LAST_KEY = 'wp_last_group_id'

  /** Error text for app.* codes, then this feature's groups2.* codes. */
  function errMsg(err) {
    var code = String((err && err.message) || '').replace(/_([a-z])/g, function (_, c) {
      return c.toUpperCase()
    })
    if (window.I18N && window.I18N['app.' + code]) return window.I18N['app.' + code]
    if (window.I18N && window.I18N['groups2.' + code]) return window.I18N['groups2.' + code]
    return T('common.error')
  }

  function lastGroup() {
    try {
      return localStorage.getItem(LAST_KEY)
    } catch (e) {
      return null
    }
  }

  // Poster of the shared room (a real poster URL or a built-in placeholder).
  api('GET', '/api/rooms/shared/' + encodeURIComponent(token))
    .then(function (d) {
      var r = d.room || {}
      var t = r.thumbnailFilename
      if (!t) return
      var src = /^https?:\/\//i.test(t) ? t : '/thumbnails/' + encodeURIComponent(t)
      document.getElementById('shareThumb').innerHTML =
        '<img src="' + esc(src) + '" alt="" referrerpolicy="no-referrer" onerror="this.remove()" />'
    })
    .catch(function () {})

  api('GET', '/api/groups')
    .then(function (d) {
      var groups = d.groups || []
      if (!groups.length) {
        noGroups.hidden = false
        select.hidden = true
        btn.hidden = true
        return
      }
      var last = lastGroup()
      select.innerHTML = groups
        .map(function (g) {
          return '<option value="' + g.id + '"' + (String(g.id) === last ? ' selected' : '') + '>' + esc(g.name) + '</option>'
        })
        .join('')
      select.disabled = false
      btn.disabled = false
    })
    .catch(function (err) {
      toast(errMsg(err), 'error')
    })

  btn.addEventListener('click', function () {
    var groupId = Number(select.value)
    if (!groupId) return
    btn.disabled = true
    btn.textContent = T('groups2.copying')
    api('POST', '/api/rooms/shared/' + encodeURIComponent(token) + '/copy', { groupId: groupId })
      .then(function (d) {
        try {
          localStorage.setItem(LAST_KEY, String(groupId))
        } catch (e) {}
        toast(T('groups2.copied'), 'success')
        location.href = '/room/' + encodeURIComponent(d.room.slug)
      })
      .catch(function (err) {
        btn.disabled = false
        btn.textContent = T('groups2.copyToGroup')
        toast(errMsg(err), 'error')
      })
  })
})()
