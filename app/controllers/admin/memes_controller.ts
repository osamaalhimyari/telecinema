import { unlink } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import SoundMeme from '#models/sound_meme'
import { getMemeLibrary, invalidateMemeLibrary } from '#services/meme_library'
import { io } from '#start/socket'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Moderation for the shared soundboard.
 *
 * Clients can upload and play but never delete — the library is shared by
 * everyone with no accounts, so removal is an admin-only action. Renaming lives
 * here too, since a clip's name is the only thing about it that is worth fixing
 * after the fact (the audio is immutable and content-addressed).
 */
export default class MemesController {
  /** Drops the cached API payload and nudges every client to re-fetch. */
  private async publish() {
    invalidateMemeLibrary()
    const { revision } = await getMemeLibrary()
    io?.emit('meme_library_updated', { revision })
  }

  /** The library, newest first. */
  async index({ view }: HttpContext) {
    const memes = await SoundMeme.query().orderBy('created_at', 'desc').orderBy('id', 'desc')
    const totalBytes = memes.reduce((sum, m) => sum + m.fileSize, 0)
    return view.render('admin/memes/index', {
      memes,
      totalBytes,
      totalKb: Math.round(totalBytes / 1024),
    })
  }

  /** Renames a clip. The audio itself is immutable, so this is the only edit. */
  async update({ params, request, response, session }: HttpContext) {
    const meme = await SoundMeme.findOrFail(params.id)
    const name = String(request.input('name') ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()

    if (!name) {
      session.flash('error', 'A meme needs a name.')
      return response.redirect().back()
    }

    meme.name = name.slice(0, 40)
    await meme.save()

    await this.publish()
    session.flash('success', `Renamed to "${meme.name}".`)
    return response.redirect('/admin/memes')
  }

  /**
   * Deletes a clip and its audio file.
   *
   * Clients that already cached it keep their local copy until they clear it —
   * there is no "un-cache" push, and inventing one would mean tracking who has
   * what. The clip simply stops appearing on the board and can no longer be
   * fetched, which is what moderation actually needs.
   */
  async destroy({ params, response, session }: HttpContext) {
    const meme = await SoundMeme.findOrFail(params.id)
    const name = meme.name

    await unlink(app.makePath('storage/memes', meme.filename)).catch(() => {})
    await meme.delete()

    await this.publish()
    session.flash('success', `Deleted "${name}".`)
    return response.redirect('/admin/memes')
  }
}
