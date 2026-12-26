import { readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import type { HttpContext } from '@adonisjs/core/http'
import { findRoomForUser } from '#services/access'
import { apiUser } from '#services/access'
import { askMoby, mobyBody, MobyFailure, mobyModel, MOBY_AUDIO_MAX, MOBY_IMAGE_MAX } from '#services/moby_ai'
import { roomChatMessage, roomChatTail } from '#start/socket'

const AUDIO_MIME: Record<string, string> = {
  '.m4a': 'audio/m4a',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mp3',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
}

const STATUS: Record<string, number> = { moby_off: 503, moby_busy: 429, moby_limit: 429, moby_failed: 502 }

/**
 * POST /api/rooms/:slug/moby — a question to Moby from a room the caller may
 * open. Body: `question`, `aboutId` (the chat message it is about: its text,
 * or its recording when it is a voice message), `episode`, `position`,
 * `duration`, `subtitles[]`, and `image` (the frame on screen, base64 JPEG or
 * PNG). The answer comes back as text; the caller posts it to the chat.
 * With `prepare`, nothing is sent to Google: the ready request comes back for
 * a user who has their own key.
 */
export default class MobyApiController {
  async ask(ctx: HttpContext) {
    const { request, response } = ctx
    const user = apiUser(ctx)
    const room = await findRoomForUser(ctx.params.slug, user)
    if (!room || !user) return response.status(404).json({ success: false, message: 'room_not_found' })

    const num = (v: unknown) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null)
    const about = roomChatMessage(room.slug, String(request.input('aboutId') ?? ''))

    try {
      const question = {
        question: String(request.input('question') ?? ''),
        room: room.name,
        episode: String(request.input('episode') ?? ''),
        position: num(request.input('position')),
        duration: num(request.input('duration')),
        subtitles: Array.isArray(request.input('subtitles')) ? request.input('subtitles').slice(-24).map(String) : [],
        about: about && !about.audioUrl && about.text ? `${about.name}: ${about.text}` : undefined,
        chat: roomChatTail(room.slug, 12)
          .filter((m) => !m.audioUrl && m.text)
          .map((m) => `${m.name}: ${m.text}`),
        image: this.image(request.input('image')),
        audio: about?.audioUrl ? await this.voice(about.audioUrl) : undefined,
      }
      // A user with their own Gemini key: the server only puts the request
      // together (it knows the room, the chat and the voice message). The
      // user's device sends it to Google itself, so the key never comes here
      // and the shared key and its daily limit are not used.
      if (request.input('prepare')) {
        return response.json({ success: true, data: { model: await mobyModel(), body: mobyBody(question) } })
      }
      const answer = await askMoby(user.id, question)
      return response.json({ success: true, data: { answer } })
    } catch (e) {
      const code = e instanceof MobyFailure ? e.code : 'moby_failed'
      if (code === 'moby_failed' || code === 'moby_off') logger.warn({ err: (e as Error).message }, 'moby: no answer')
      return response.status(STATUS[code] ?? 502).json({ success: false, message: code })
    }
  }

  /** The frame: base64 of a real JPEG or PNG within the size cap, else nothing. */
  private image(raw: unknown) {
    if (typeof raw !== 'string' || !raw || raw.length > MOBY_IMAGE_MAX * 1.4) return undefined
    const data = Buffer.from(raw.replace(/^data:image\/\w+;base64,/, ''), 'base64')
    if (data.length < 100 || data.length > MOBY_IMAGE_MAX) return undefined
    if (data[0] === 0xff && data[1] === 0xd8) return { mime: 'image/jpeg', data }
    if (data[0] === 0x89 && data[1] === 0x50) return { mime: 'image/png', data }
    return undefined
  }

  /** A voice message of the chat, read from where the server keeps them. */
  private async voice(audioUrl: string) {
    const name = basename(audioUrl)
    const mime = AUDIO_MIME[extname(name).toLowerCase()]
    if (!mime) return undefined
    const path = app.makePath('public/voice', name)
    try {
      if ((await stat(path)).size > MOBY_AUDIO_MAX) return undefined
      return { mime, data: await readFile(path) }
    } catch {
      return undefined
    }
  }
}
