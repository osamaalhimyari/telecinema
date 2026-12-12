import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'

/**
 * The website's socket connection authenticates like the app: with an access
 * token passed as `auth.token`. Pages that open a socket (home, room) render a
 * short-lived token for the signed-in session user.
 *
 * The token carries only the `socket` ability: the socket handshake accepts
 * it, the HTTP API and media routes refuse it (see `isSocketOnlyToken`). One
 * token is kept per website session and reused until it is near expiry;
 * logout deletes it. Expired ones are pruned here.
 */
const NAME = 'web-socket'
export const SOCKET_ABILITY = 'socket'
const SESSION_KEY = 'ws_token'
const LIFETIME_HOURS = 12
/** Mint a new one when less than this is left. */
const RENEW_MS = 60 * 60 * 1000

export async function webSocketToken(user: User | null, session?: HttpContext['session']): Promise<string> {
  if (!user) return ''
  const kept = session?.get(SESSION_KEY) as { id: number; value: string; userId: number; exp: number } | undefined
  if (kept && kept.userId === user.id && kept.exp - Date.now() > RENEW_MS) {
    const alive = await db.from('auth_access_tokens').where('id', kept.id).first()
    if (alive) return kept.value
  }
  await db
    .from('auth_access_tokens')
    .where('name', NAME)
    .where('expires_at', '<', DateTime.now().toSQL({ includeOffset: false })!)
    .delete()
    .catch(() => {})
  const token = await User.accessTokens.create(user, [SOCKET_ABILITY], { name: NAME, expiresIn: `${LIFETIME_HOURS} hours` })
  const value = token.value!.release()
  session?.put(SESSION_KEY, { id: Number(token.identifier), value, userId: user.id, exp: Date.now() + LIFETIME_HOURS * 3600_000 })
  return value
}

/** Website logout: delete this session's socket token. */
export async function revokeWebSocketToken(session: HttpContext['session']): Promise<void> {
  const kept = session.get(SESSION_KEY) as { id: number } | undefined
  if (kept?.id) await db.from('auth_access_tokens').where('id', kept.id).delete().catch(() => {})
  session.forget(SESSION_KEY)
}

/** A token that only opens the socket (the web page's), not the HTTP API. */
export function isSocketOnlyToken(user: unknown): boolean {
  const token = (user as { currentAccessToken?: { abilities?: string[] } } | null)?.currentAccessToken
  return !!token && Array.isArray(token.abilities) && !token.abilities.includes('*')
}
