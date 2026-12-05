import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'home': { paramsTuple?: []; params?: {} }
    'rooms.create': { paramsTuple?: []; params?: {} }
    'rooms.store': { paramsTuple?: []; params?: {} }
    'rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.unlock': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.destroy': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'videos.streamTorrent': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.streamYoutube': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.hls': { paramsTuple: [ParamValue,...ParamValue[]]; params: {'slug': ParamValue,'*': ParamValue[]} }
    'rooms.subtitle': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitles.search': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitle.attach': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.update': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'subtitles.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'api.auth.google': { paramsTuple?: []; params?: {} }
    'api.app.version': { paramsTuple?: []; params?: {} }
    'api.app.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.auth.me': { paramsTuple?: []; params?: {} }
    'api.auth.logout': { paramsTuple?: []; params?: {} }
    'api.groups.index': { paramsTuple?: []; params?: {} }
    'api.groups.store': { paramsTuple?: []; params?: {} }
    'api.groups.join': { paramsTuple?: []; params?: {} }
    'api.groups.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.revokeInvite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.removeMember': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'userId': ParamValue} }
    'api.rooms.index': { paramsTuple?: []; params?: {} }
    'api.rooms.store': { paramsTuple?: []; params?: {} }
    'api.rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'api.operations.index': { paramsTuple?: []; params?: {} }
    'api.rooms.cancelDownload': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'api.rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.update': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.unlock': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.destroy': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.subtitle': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.voice': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.favorites.index': { paramsTuple?: []; params?: {} }
    'api.favorites.store': { paramsTuple?: []; params?: {} }
    'api.favorites.destroy': { paramsTuple: [ParamValue]; params: {'mediaId': ParamValue} }
    'api.topcinema.hosts': { paramsTuple?: []; params?: {} }
    'api.topcinema.resolve': { paramsTuple?: []; params?: {} }
    'api.iwaatch.resolve': { paramsTuple?: []; params?: {} }
    'api.emojis.index': { paramsTuple?: []; params?: {} }
    'api.memes.index': { paramsTuple?: []; params?: {} }
    'api.memes.store': { paramsTuple?: []; params?: {} }
    'api.memes.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'new_account.create': { paramsTuple?: []; params?: {} }
    'new_account.store': { paramsTuple?: []; params?: {} }
    'session.create': { paramsTuple?: []; params?: {} }
    'session.store': { paramsTuple?: []; params?: {} }
    'session.destroy': { paramsTuple?: []; params?: {} }
    'admin.login': { paramsTuple?: []; params?: {} }
    'admin.login.store': { paramsTuple?: []; params?: {} }
    'admin.logout': { paramsTuple?: []; params?: {} }
    'admin.versions.index': { paramsTuple?: []; params?: {} }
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
    'admin.memes.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.memes.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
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
    'home': { paramsTuple?: []; params?: {} }
    'rooms.create': { paramsTuple?: []; params?: {} }
    'rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'videos.streamTorrent': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.streamYoutube': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.hls': { paramsTuple: [ParamValue,...ParamValue[]]; params: {'slug': ParamValue,'*': ParamValue[]} }
    'rooms.subtitles.search': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'subtitles.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'api.app.version': { paramsTuple?: []; params?: {} }
    'api.app.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.auth.me': { paramsTuple?: []; params?: {} }
    'api.groups.index': { paramsTuple?: []; params?: {} }
    'api.groups.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.rooms.index': { paramsTuple?: []; params?: {} }
    'api.rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'api.operations.index': { paramsTuple?: []; params?: {} }
    'api.rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.favorites.index': { paramsTuple?: []; params?: {} }
    'api.topcinema.hosts': { paramsTuple?: []; params?: {} }
    'api.topcinema.resolve': { paramsTuple?: []; params?: {} }
    'api.iwaatch.resolve': { paramsTuple?: []; params?: {} }
    'api.emojis.index': { paramsTuple?: []; params?: {} }
    'api.memes.index': { paramsTuple?: []; params?: {} }
    'api.memes.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'new_account.create': { paramsTuple?: []; params?: {} }
    'session.create': { paramsTuple?: []; params?: {} }
    'admin.login': { paramsTuple?: []; params?: {} }
    'admin.versions.index': { paramsTuple?: []; params?: {} }
    'admin.versions.create': { paramsTuple?: []; params?: {} }
    'admin.versions.edit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.index': { paramsTuple?: []; params?: {} }
    'admin.emojis.groups': { paramsTuple?: []; params?: {} }
    'admin.memes.index': { paramsTuple?: []; params?: {} }
    'admin.scrapers.index': { paramsTuple?: []; params?: {} }
    'browse.start': { paramsTuple?: []; params?: {} }
    'browse.video': { paramsTuple?: []; params?: {} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  HEAD: {
    'home': { paramsTuple?: []; params?: {} }
    'rooms.create': { paramsTuple?: []; params?: {} }
    'rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'videos.streamTorrent': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.streamYoutube': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'videos.hls': { paramsTuple: [ParamValue,...ParamValue[]]; params: {'slug': ParamValue,'*': ParamValue[]} }
    'rooms.subtitles.search': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'subtitles.stream': { paramsTuple: [ParamValue]; params: {'filename': ParamValue} }
    'api.app.version': { paramsTuple?: []; params?: {} }
    'api.app.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.auth.me': { paramsTuple?: []; params?: {} }
    'api.groups.index': { paramsTuple?: []; params?: {} }
    'api.groups.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.rooms.index': { paramsTuple?: []; params?: {} }
    'api.rooms.downloadProgress': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'api.operations.index': { paramsTuple?: []; params?: {} }
    'api.rooms.show': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.favorites.index': { paramsTuple?: []; params?: {} }
    'api.topcinema.hosts': { paramsTuple?: []; params?: {} }
    'api.topcinema.resolve': { paramsTuple?: []; params?: {} }
    'api.iwaatch.resolve': { paramsTuple?: []; params?: {} }
    'api.emojis.index': { paramsTuple?: []; params?: {} }
    'api.memes.index': { paramsTuple?: []; params?: {} }
    'api.memes.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'new_account.create': { paramsTuple?: []; params?: {} }
    'session.create': { paramsTuple?: []; params?: {} }
    'admin.login': { paramsTuple?: []; params?: {} }
    'admin.versions.index': { paramsTuple?: []; params?: {} }
    'admin.versions.create': { paramsTuple?: []; params?: {} }
    'admin.versions.edit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.emojis.index': { paramsTuple?: []; params?: {} }
    'admin.emojis.groups': { paramsTuple?: []; params?: {} }
    'admin.memes.index': { paramsTuple?: []; params?: {} }
    'admin.scrapers.index': { paramsTuple?: []; params?: {} }
    'browse.start': { paramsTuple?: []; params?: {} }
    'browse.video': { paramsTuple?: []; params?: {} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  POST: {
    'rooms.store': { paramsTuple?: []; params?: {} }
    'rooms.unlock': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.destroy': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitle': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'rooms.subtitle.attach': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.auth.google': { paramsTuple?: []; params?: {} }
    'api.auth.logout': { paramsTuple?: []; params?: {} }
    'api.groups.store': { paramsTuple?: []; params?: {} }
    'api.groups.join': { paramsTuple?: []; params?: {} }
    'api.groups.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.rooms.store': { paramsTuple?: []; params?: {} }
    'api.rooms.cancelDownload': { paramsTuple: [ParamValue]; params: {'jobId': ParamValue} }
    'api.rooms.unlock': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.subtitle': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.rooms.voice': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'api.favorites.store': { paramsTuple?: []; params?: {} }
    'api.memes.store': { paramsTuple?: []; params?: {} }
    'new_account.store': { paramsTuple?: []; params?: {} }
    'session.store': { paramsTuple?: []; params?: {} }
    'session.destroy': { paramsTuple?: []; params?: {} }
    'admin.login.store': { paramsTuple?: []; params?: {} }
    'admin.logout': { paramsTuple?: []; params?: {} }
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
    'admin.memes.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.memes.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.scrapers.store': { paramsTuple?: []; params?: {} }
    'admin.scrapers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.scrapers.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'admin.scrapers.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  PUT: {
    'rooms.update': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  PATCH: {
    'api.groups.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.rooms.update': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
    'browse.proxy': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  DELETE: {
    'api.groups.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.revokeInvite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.groups.removeMember': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'userId': ParamValue} }
    'api.rooms.destroy': { paramsTuple: [ParamValue]; params: {'slug': ParamValue} }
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