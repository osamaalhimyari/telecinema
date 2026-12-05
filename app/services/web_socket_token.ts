import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'

/**
 * The website's socket connection authenticates like the app: with an access
 * token passed as `auth.token`. Pages that open a socket (home, room) render a
 * short-lived token for the signed-in session user. Expired ones are pruned
 * here, so page views don't pile up rows.
 */
const NAME = 'web-socket'

export async function webSocketToken(user: User | null): Promise<string> {
  if (!user) return ''
  await db
    .from('auth_access_tokens')
    .where('name', NAME)
    .where('expires_at', '<', DateTime.now().toSQL({ includeOffset: false })!)
    .delete()
    .catch(() => {})
  const token = await User.accessTokens.create(user, ['*'], { name: NAME, expiresIn: '12 hours' })
  return token.value!.release()
}
