import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'catalog.imdbEpisodes': { paramsTuple?: []; params?: {} }
    'catalog.cinemaList': { paramsTuple?: []; params?: {} }
    'catalog.cinemaSearch': { paramsTuple?: []; params?: {} }
    'catalog.cinemaTitle': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'id': ParamValue} }
    'catalog.cinemaSeason': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'web.themeEffects': { paramsTuple?: []; params?: {} }
    'home': { paramsTuple?: []; params?: {} }
    'web.auth.google': { paramsTuple?: []; params?: {} }
    'web.group': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'web.browse': { paramsTuple?: []; params?: {} }
    'web.title': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'id': ParamValue} }
    'web.cinemaTitle': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'id': ParamValue} }
    'web.favorites': { paramsTuple?: []; params?: {} }
    'web.settings': { paramsTuple?: []; params?: {} }
    'web.downloads': { paramsTuple?: []; params?: {} }
    'web.memes': { paramsTuple?: []; params?: {} }
    'push.image': { paramsTuple: [ParamValue]; params: {'file': ParamValue} }
    'web.logout': { paramsTuple?: []; params?: {} }
    'web.join': { paramsTuple: [ParamValue]; params: {'code': ParamValue} }
    'web.shareRoom': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'rooms.create': { paramsTuple?: []; params?: {} }
    'rooms.store': { paramsTuple?: []; params?: {} }
    'rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.unlock': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.destroy': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitle': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitles.search': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitle.attach': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitle.personal': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.update': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'subtitles.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'videos.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'videos.streamTorrent': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.streamYoutube': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.streamExt': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.hls': { paramsTuple: [ParamValue,...ParamValue[]]; params: {'slug': ParamValue,'*': ParamValue[]} }
    'api.auth.google': { paramsTuple?: []; params?: {} }
    'api.showcase': { paramsTuple?: []; params?: {} }
    'api.app.version': { paramsTuple?: []; params?: {} }
    'api.app.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.theme.show': { paramsTuple?: []; params?: {} }
    'api.device': { paramsTuple?: []; params?: {} }
    'api.auth.me': { paramsTuple?: []; params?: {} }
    'api.auth.watched': { paramsTuple?: []; params?: {} }
    'api.auth.preferences': { paramsTuple?: []; params?: {} }
    'api.auth.logout': { paramsTuple?: []; params?: {} }
    'api.groups.index': { paramsTuple?: []; params?: {} }
    'api.groups.store': { paramsTuple?: []; params?: {} }
    'api.groups.join': { paramsTuple?: []; params?: {} }
    'api.groups.public': { paramsTuple?: []; params?: {} }
    'api.groups.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.revokeInvite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.joinPublic': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.removeMember': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'userId': ParamValue} }
    'api.rooms.index': { paramsTuple?: []; params?: {} }
    'api.rooms.store': { paramsTuple?: []; params?: {} }
    'api.rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'api.operations.index': { paramsTuple?: []; params?: {} }
    'api.rooms.cancelDownload': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'api.rooms.shared': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'api.rooms.shared.copy': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'api.rooms.shareLink': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.update': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.unlock': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.source': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.streamRefresh': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.destroy': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.video.destroy': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.subtitle': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.voice': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.moby': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.report': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.push.config': { paramsTuple?: []; params?: {} }
    'api.push.register': { paramsTuple?: []; params?: {} }
    'api.push.unregister': { paramsTuple?: []; params?: {} }
    'api.rooms.invite': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.settings': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.permissions': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.permissions.update': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.transfer': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.rsvp': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.rsvp.answer': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.events': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.episodes': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.episodes.store': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.episodes.update': { paramsTuple: [ParamValue,ParamValue]; params: {'slug': ParamValue,'id': ParamValue} }
    'api.rooms.episodes.destroy': { paramsTuple: [ParamValue,ParamValue]; params: {'slug': ParamValue,'id': ParamValue} }
    'api.rooms.episodes.play': { paramsTuple: [ParamValue,ParamValue]; params: {'slug': ParamValue,'id': ParamValue} }
    'api.groups.mute': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.quickMessages.index': { paramsTuple?: []; params?: {} }
    'api.quickMessages.replace': { paramsTuple?: []; params?: {} }
    'api.favorites.index': { paramsTuple?: []; params?: {} }
    'api.releases.index': { paramsTuple?: []; params?: {} }
    'api.releases.mute': { paramsTuple?: []; params?: {} }
    'api.favorites.store': { paramsTuple?: []; params?: {} }
    'api.favorites.destroy': { paramsTuple: [ParamValue]; params: {'mediaId': ParamValue} }
    'api.sources.index': { paramsTuple?: []; params?: {} }
    'api.sources.find': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'api.sources.episodes': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'api.sources.resolve': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'api.topcinema.hosts': { paramsTuple?: []; params?: {} }
    'api.topcinema.resolve': { paramsTuple?: []; params?: {} }
    'api.iwaatch.resolve': { paramsTuple?: []; params?: {} }
    'api.emojis.index': { paramsTuple?: []; params?: {} }
    'api.memes.index': { paramsTuple?: []; params?: {} }
    'api.memes.store': { paramsTuple?: []; params?: {} }
    'api.memes.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.login': { paramsTuple?: []; params?: {} }
    'admin.login.store': { paramsTuple?: []; params?: {} }
    'admin.logout': { paramsTuple?: []; params?: {} }
    'admin.versions.index': { paramsTuple?: []; params?: {} }
    'admin.users.index': { paramsTuple?: []; params?: {} }
    'admin.users.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.users.block': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.users.unblock': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.users.logout': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.users.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.index': { paramsTuple?: []; params?: {} }
    'admin.groups.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.rename': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.owner': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.inviteReset': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.inviteOff': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.removeMember': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'userId': ParamValue} }
    'admin.groups.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.rooms.index': { paramsTuple?: []; params?: {} }
    'admin.rooms.move': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.rooms.unlock': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.rooms.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.notifications.create': { paramsTuple?: []; params?: {} }
    'admin.releases.index': { paramsTuple?: []; params?: {} }
    'admin.notifications.store': { paramsTuple?: []; params?: {} }
    'admin.settings.index': { paramsTuple?: []; params?: {} }
    'admin.settings.update': { paramsTuple: [ParamValue]; params: {'section': ParamValue} }
    'admin.versions.create': { paramsTuple?: []; params?: {} }
    'admin.versions.store': { paramsTuple?: []; params?: {} }
    'admin.versions.edit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.versions.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.versions.block': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.versions.unblock': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.versions.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.index': { paramsTuple?: []; params?: {} }
    'admin.emojis.store': { paramsTuple?: []; params?: {} }
    'admin.emojis.update': { paramsTuple?: []; params?: {} }
    'admin.emojis.groups': { paramsTuple?: []; params?: {} }
    'admin.emojis.groups.store': { paramsTuple?: []; params?: {} }
    'admin.emojis.groups.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.groups.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.groups.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.memes.index': { paramsTuple?: []; params?: {} }
    'admin.themes.index': { paramsTuple?: []; params?: {} }
    'admin.themes.store': { paramsTuple?: []; params?: {} }
    'admin.themes.off': { paramsTuple?: []; params?: {} }
    'admin.themes.schedule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.themes.activate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.themes.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.themes.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.storage.index': { paramsTuple?: []; params?: {} }
    'admin.storage.store': { paramsTuple?: []; params?: {} }
    'admin.storage.download': { paramsTuple?: []; params?: {} }
    'admin.media.index': { paramsTuple?: []; params?: {} }
    'admin.media.store': { paramsTuple?: []; params?: {} }
    'admin.media.download': { paramsTuple?: []; params?: {} }
    'admin.media.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.media.check': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.media.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.devices.index': { paramsTuple?: []; params?: {} }
    'admin.usage.index': { paramsTuple?: []; params?: {} }
    'admin.reports.index': { paramsTuple?: []; params?: {} }
    'admin.reports.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.devices.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.devices.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.backup.index': { paramsTuple?: []; params?: {} }
    'admin.backup.test': { paramsTuple?: []; params?: {} }
    'admin.backup.run': { paramsTuple?: []; params?: {} }
    'admin.storage.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.storage.check': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.storage.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.memes.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.memes.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.index': { paramsTuple?: []; params?: {} }
    'admin.sources.upload': { paramsTuple?: []; params?: {} }
    'admin.sources.check': { paramsTuple?: []; params?: {} }
    'admin.sources.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.restore': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.test': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.scrapers.index': { paramsTuple?: []; params?: {} }
    'admin.scrapers.store': { paramsTuple?: []; params?: {} }
    'admin.scrapers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.scrapers.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.scrapers.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'browse.start': { paramsTuple?: []; params?: {} }
    'browse.video': { paramsTuple?: []; params?: {} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  GET: {
    'catalog.imdbEpisodes': { paramsTuple?: []; params?: {} }
    'catalog.cinemaList': { paramsTuple?: []; params?: {} }
    'catalog.cinemaSearch': { paramsTuple?: []; params?: {} }
    'catalog.cinemaTitle': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'id': ParamValue} }
    'catalog.cinemaSeason': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'web.themeEffects': { paramsTuple?: []; params?: {} }
    'home': { paramsTuple?: []; params?: {} }
    'web.group': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'web.browse': { paramsTuple?: []; params?: {} }
    'web.title': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'id': ParamValue} }
    'web.cinemaTitle': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'id': ParamValue} }
    'web.favorites': { paramsTuple?: []; params?: {} }
    'web.settings': { paramsTuple?: []; params?: {} }
    'web.downloads': { paramsTuple?: []; params?: {} }
    'web.memes': { paramsTuple?: []; params?: {} }
    'push.image': { paramsTuple: [ParamValue]; params: {'file': ParamValue} }
    'web.join': { paramsTuple: [ParamValue]; params: {'code': ParamValue} }
    'web.shareRoom': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'rooms.create': { paramsTuple?: []; params?: {} }
    'rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitles.search': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'subtitles.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'videos.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'videos.streamTorrent': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.streamYoutube': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.streamExt': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.hls': { paramsTuple: [ParamValue,...ParamValue[]]; params: {'slug': ParamValue,'*': ParamValue[]} }
    'api.showcase': { paramsTuple?: []; params?: {} }
    'api.app.version': { paramsTuple?: []; params?: {} }
    'api.app.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.theme.show': { paramsTuple?: []; params?: {} }
    'api.device': { paramsTuple?: []; params?: {} }
    'api.auth.me': { paramsTuple?: []; params?: {} }
    'api.auth.watched': { paramsTuple?: []; params?: {} }
    'api.groups.index': { paramsTuple?: []; params?: {} }
    'api.groups.public': { paramsTuple?: []; params?: {} }
    'api.groups.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.rooms.index': { paramsTuple?: []; params?: {} }
    'api.rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'api.operations.index': { paramsTuple?: []; params?: {} }
    'api.rooms.shared': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'api.rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.push.config': { paramsTuple?: []; params?: {} }
    'api.rooms.permissions': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.rsvp': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.events': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.episodes': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.quickMessages.index': { paramsTuple?: []; params?: {} }
    'api.favorites.index': { paramsTuple?: []; params?: {} }
    'api.releases.index': { paramsTuple?: []; params?: {} }
    'api.sources.index': { paramsTuple?: []; params?: {} }
    'api.topcinema.hosts': { paramsTuple?: []; params?: {} }
    'api.topcinema.resolve': { paramsTuple?: []; params?: {} }
    'api.iwaatch.resolve': { paramsTuple?: []; params?: {} }
    'api.emojis.index': { paramsTuple?: []; params?: {} }
    'api.memes.index': { paramsTuple?: []; params?: {} }
    'api.memes.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.login': { paramsTuple?: []; params?: {} }
    'admin.versions.index': { paramsTuple?: []; params?: {} }
    'admin.users.index': { paramsTuple?: []; params?: {} }
    'admin.users.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.index': { paramsTuple?: []; params?: {} }
    'admin.groups.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.rooms.index': { paramsTuple?: []; params?: {} }
    'admin.notifications.create': { paramsTuple?: []; params?: {} }
    'admin.releases.index': { paramsTuple?: []; params?: {} }
    'admin.settings.index': { paramsTuple?: []; params?: {} }
    'admin.versions.create': { paramsTuple?: []; params?: {} }
    'admin.versions.edit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.index': { paramsTuple?: []; params?: {} }
    'admin.emojis.groups': { paramsTuple?: []; params?: {} }
    'admin.memes.index': { paramsTuple?: []; params?: {} }
    'admin.themes.index': { paramsTuple?: []; params?: {} }
    'admin.themes.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.storage.index': { paramsTuple?: []; params?: {} }
    'admin.storage.download': { paramsTuple?: []; params?: {} }
    'admin.media.index': { paramsTuple?: []; params?: {} }
    'admin.media.download': { paramsTuple?: []; params?: {} }
    'admin.devices.index': { paramsTuple?: []; params?: {} }
    'admin.usage.index': { paramsTuple?: []; params?: {} }
    'admin.reports.index': { paramsTuple?: []; params?: {} }
    'admin.backup.index': { paramsTuple?: []; params?: {} }
    'admin.sources.index': { paramsTuple?: []; params?: {} }
    'admin.scrapers.index': { paramsTuple?: []; params?: {} }
    'browse.start': { paramsTuple?: []; params?: {} }
    'browse.video': { paramsTuple?: []; params?: {} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  HEAD: {
    'catalog.imdbEpisodes': { paramsTuple?: []; params?: {} }
    'catalog.cinemaList': { paramsTuple?: []; params?: {} }
    'catalog.cinemaSearch': { paramsTuple?: []; params?: {} }
    'catalog.cinemaTitle': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'id': ParamValue} }
    'catalog.cinemaSeason': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'web.themeEffects': { paramsTuple?: []; params?: {} }
    'home': { paramsTuple?: []; params?: {} }
    'web.group': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'web.browse': { paramsTuple?: []; params?: {} }
    'web.title': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'id': ParamValue} }
    'web.cinemaTitle': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'id': ParamValue} }
    'web.favorites': { paramsTuple?: []; params?: {} }
    'web.settings': { paramsTuple?: []; params?: {} }
    'web.downloads': { paramsTuple?: []; params?: {} }
    'web.memes': { paramsTuple?: []; params?: {} }
    'push.image': { paramsTuple: [ParamValue]; params: {'file': ParamValue} }
    'web.join': { paramsTuple: [ParamValue]; params: {'code': ParamValue} }
    'web.shareRoom': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'rooms.create': { paramsTuple?: []; params?: {} }
    'rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitles.search': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'subtitles.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'videos.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'videos.streamTorrent': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.streamYoutube': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.streamExt': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.hls': { paramsTuple: [ParamValue,...ParamValue[]]; params: {'slug': ParamValue,'*': ParamValue[]} }
    'api.showcase': { paramsTuple?: []; params?: {} }
    'api.app.version': { paramsTuple?: []; params?: {} }
    'api.app.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.theme.show': { paramsTuple?: []; params?: {} }
    'api.device': { paramsTuple?: []; params?: {} }
    'api.auth.me': { paramsTuple?: []; params?: {} }
    'api.auth.watched': { paramsTuple?: []; params?: {} }
    'api.groups.index': { paramsTuple?: []; params?: {} }
    'api.groups.public': { paramsTuple?: []; params?: {} }
    'api.groups.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.rooms.index': { paramsTuple?: []; params?: {} }
    'api.rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'api.operations.index': { paramsTuple?: []; params?: {} }
    'api.rooms.shared': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'api.rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.push.config': { paramsTuple?: []; params?: {} }
    'api.rooms.permissions': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.rsvp': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.events': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.episodes': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.quickMessages.index': { paramsTuple?: []; params?: {} }
    'api.favorites.index': { paramsTuple?: []; params?: {} }
    'api.releases.index': { paramsTuple?: []; params?: {} }
    'api.sources.index': { paramsTuple?: []; params?: {} }
    'api.topcinema.hosts': { paramsTuple?: []; params?: {} }
    'api.topcinema.resolve': { paramsTuple?: []; params?: {} }
    'api.iwaatch.resolve': { paramsTuple?: []; params?: {} }
    'api.emojis.index': { paramsTuple?: []; params?: {} }
    'api.memes.index': { paramsTuple?: []; params?: {} }
    'api.memes.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.login': { paramsTuple?: []; params?: {} }
    'admin.versions.index': { paramsTuple?: []; params?: {} }
    'admin.users.index': { paramsTuple?: []; params?: {} }
    'admin.users.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.index': { paramsTuple?: []; params?: {} }
    'admin.groups.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.rooms.index': { paramsTuple?: []; params?: {} }
    'admin.notifications.create': { paramsTuple?: []; params?: {} }
    'admin.releases.index': { paramsTuple?: []; params?: {} }
    'admin.settings.index': { paramsTuple?: []; params?: {} }
    'admin.versions.create': { paramsTuple?: []; params?: {} }
    'admin.versions.edit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.index': { paramsTuple?: []; params?: {} }
    'admin.emojis.groups': { paramsTuple?: []; params?: {} }
    'admin.memes.index': { paramsTuple?: []; params?: {} }
    'admin.themes.index': { paramsTuple?: []; params?: {} }
    'admin.themes.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.storage.index': { paramsTuple?: []; params?: {} }
    'admin.storage.download': { paramsTuple?: []; params?: {} }
    'admin.media.index': { paramsTuple?: []; params?: {} }
    'admin.media.download': { paramsTuple?: []; params?: {} }
    'admin.devices.index': { paramsTuple?: []; params?: {} }
    'admin.usage.index': { paramsTuple?: []; params?: {} }
    'admin.reports.index': { paramsTuple?: []; params?: {} }
    'admin.backup.index': { paramsTuple?: []; params?: {} }
    'admin.sources.index': { paramsTuple?: []; params?: {} }
    'admin.scrapers.index': { paramsTuple?: []; params?: {} }
    'browse.start': { paramsTuple?: []; params?: {} }
    'browse.video': { paramsTuple?: []; params?: {} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  POST: {
    'web.auth.google': { paramsTuple?: []; params?: {} }
    'web.logout': { paramsTuple?: []; params?: {} }
    'rooms.store': { paramsTuple?: []; params?: {} }
    'rooms.unlock': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.destroy': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitle': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitle.attach': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitle.personal': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.auth.google': { paramsTuple?: []; params?: {} }
    'api.auth.logout': { paramsTuple?: []; params?: {} }
    'api.groups.store': { paramsTuple?: []; params?: {} }
    'api.groups.join': { paramsTuple?: []; params?: {} }
    'api.groups.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.joinPublic': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.rooms.store': { paramsTuple?: []; params?: {} }
    'api.rooms.cancelDownload': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'api.rooms.shared.copy': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'api.rooms.shareLink': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.unlock': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.source': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.streamRefresh': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.subtitle': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.voice': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.moby': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.report': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.push.register': { paramsTuple?: []; params?: {} }
    'api.push.unregister': { paramsTuple?: []; params?: {} }
    'api.rooms.invite': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.transfer': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.rsvp.answer': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.episodes.store': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.episodes.play': { paramsTuple: [ParamValue,ParamValue]; params: {'slug': ParamValue,'id': ParamValue} }
    'api.releases.mute': { paramsTuple?: []; params?: {} }
    'api.favorites.store': { paramsTuple?: []; params?: {} }
    'api.sources.find': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'api.sources.episodes': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'api.sources.resolve': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'api.memes.store': { paramsTuple?: []; params?: {} }
    'admin.login.store': { paramsTuple?: []; params?: {} }
    'admin.logout': { paramsTuple?: []; params?: {} }
    'admin.users.block': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.users.unblock': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.users.logout': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.users.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.rename': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.owner': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.inviteReset': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.inviteOff': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.groups.removeMember': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'userId': ParamValue} }
    'admin.groups.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.rooms.move': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.rooms.unlock': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.rooms.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.notifications.store': { paramsTuple?: []; params?: {} }
    'admin.settings.update': { paramsTuple: [ParamValue]; params: {'section': ParamValue} }
    'admin.versions.store': { paramsTuple?: []; params?: {} }
    'admin.versions.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.versions.block': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.versions.unblock': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.versions.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.store': { paramsTuple?: []; params?: {} }
    'admin.emojis.update': { paramsTuple?: []; params?: {} }
    'admin.emojis.groups.store': { paramsTuple?: []; params?: {} }
    'admin.emojis.groups.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.groups.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.groups.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.themes.store': { paramsTuple?: []; params?: {} }
    'admin.themes.off': { paramsTuple?: []; params?: {} }
    'admin.themes.schedule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.themes.activate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.themes.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.storage.store': { paramsTuple?: []; params?: {} }
    'admin.media.store': { paramsTuple?: []; params?: {} }
    'admin.media.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.media.check': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.media.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.reports.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.devices.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.devices.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.backup.test': { paramsTuple?: []; params?: {} }
    'admin.backup.run': { paramsTuple?: []; params?: {} }
    'admin.storage.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.storage.check': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.storage.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.memes.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.memes.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.upload': { paramsTuple?: []; params?: {} }
    'admin.sources.check': { paramsTuple?: []; params?: {} }
    'admin.sources.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.restore': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.sources.test': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.scrapers.store': { paramsTuple?: []; params?: {} }
    'admin.scrapers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.scrapers.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.scrapers.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  PUT: {
    'rooms.update': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.permissions.update': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.quickMessages.replace': { paramsTuple?: []; params?: {} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  PATCH: {
    'api.auth.preferences': { paramsTuple?: []; params?: {} }
    'api.groups.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.rooms.update': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.settings': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.episodes.update': { paramsTuple: [ParamValue,ParamValue]; params: {'slug': ParamValue,'id': ParamValue} }
    'api.groups.mute': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  DELETE: {
    'api.groups.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.revokeInvite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.removeMember': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'userId': ParamValue} }
    'api.rooms.destroy': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.video.destroy': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.episodes.destroy': { paramsTuple: [ParamValue,ParamValue]; params: {'slug': ParamValue,'id': ParamValue} }
    'api.favorites.destroy': { paramsTuple: [ParamValue]; params: {'mediaId': ParamValue} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  OPTIONS: {
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}