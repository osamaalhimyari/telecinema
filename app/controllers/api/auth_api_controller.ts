import { apiUser } from '#services/access'
import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import hash from '@adonisjs/core/services/hash'
import type { HttpContext } from '@adonisjs/core/http'
import User from '#models/user'
import GroupMember from '#models/group_member'
import { googleSignInValidator } from '#validators/group'
import { verifyGoogleIdToken, GoogleAuthError } from '#services/google_auth'
import { createGroup } from '#services/access'
import { getSetting } from '#services/app_settings'
import { watchedTitles } from '#services/watch_history'

/**
 * Finds or creates the user for a verified Google identity:
 *  1. by `googleSub`
 *  2. else by verified email (links a row left by the old email/password page)
 *  3. else creates it, with a first solo group so the app is usable at once
 */
export async function upsertGoogleUser(identity: Awaited<ReturnType<typeof verifyGoogleIdToken>>) {
  let user = await User.findBy('google_sub', identity.sub)
  if (!user) {
    // Old accounts kept the email as typed (capitals); sqlite compares case-sensitively.
    user = await User.query().whereRaw('lower(email) = ?', [identity.email.toLowerCase()]).first()
    if (user) user.googleSub = identity.sub
  }
  let created = false
  if (!user) {
    user = new User()
    user.googleSub = identity.sub
    user.email = identity.email
    user.password = await hash.make(randomUUID())
    created = true
  }
  if (!user.fullName && identity.name) user.fullName = identity.name
  if (identity.picture) user.avatarUrl = identity.picture
  user.lastLoginAt = DateTime.now()
  await user.save()

  if (created || !(await GroupMember.findBy('user_id', user.id))) {
    await createGroup(user.displayName, user)
  }
  return user
}

/**
 * Sign-in for the Flutter app. The app signs in with Google on the device and
 * sends the ID token; we verify it with Google and answer with our own opaque
 * access token (`Authorization: Bearer <token>` on every later request).
 */
export default class AuthApiController {
  /** POST /api/auth/google { idToken } → { token, user } */
  async google({ request, response }: HttpContext) {
    const { idToken } = await request.validateUsing(googleSignInValidator)

    let identity
    try {
      identity = await verifyGoogleIdToken(idToken)
    } catch (error) {
      const code = error instanceof GoogleAuthError ? error.code : 'google_token_invalid'
      return response
        .status(code === 'google_not_configured' ? 503 : 401)
        .json({ success: false, message: code })
    }

    const user = await upsertGoogleUser(identity)
    if (user.isBlocked) {
      return response.status(403).json({ success: false, message: 'account_blocked' })
    }

    const days = await getSetting<number>('security', 'token_days')
    const token = await User.accessTokens.create(user, ['*'], {
      name: (request.header('user-agent') ?? 'app').slice(0, 200),
      expiresIn: `${days} days`,
    })

    return response.json({
      success: true,
      data: { token: token.value!.release(), user: user.toPublic() },
    })
  }

  /** GET /api/auth/me */
  async me({ auth, response }: HttpContext) {
    const user = auth.use('api').user
    if (!user) return response.status(401).json({ success: false, message: 'unauthenticated' })
    return response.json({ success: true, data: { user: (user as User).toPublic() } })
  }

  /**
   * GET /api/auth/watched — the titles the caller watched, most recent first
   * (names only, at most 20). The app's assistant uses it to suggest titles.
   */
  async watched(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    return ctx.response.json({ success: true, data: { titles: await watchedTitles(user.id) } })
  }

  /**
   * PATCH /api/auth/preferences { lang?, theme? } — saves the user's language
   * (en | ar) and theme (dark | light). Notifications use this language.
   */
  async preferences(ctx: HttpContext) {
    const { request, response } = ctx
    const user = apiUser(ctx)
    if (!user) return response.status(401).json({ success: false, message: 'Please sign in.' })
    const lang = request.input('lang')
    const theme = request.input('theme')
    if (lang === 'en' || lang === 'ar') user.lang = lang
    if (theme === 'dark' || theme === 'light') user.theme = theme
    await user.save()
    return response.json({ success: true, data: { user: user.toPublic() } })
  }

  /** POST /api/auth/logout — revokes the token used for this request. */
  async logout({ auth, response }: HttpContext) {
    const guard = auth.use('api')
    if (guard.user) await guard.invalidateToken()
    return response.json({ success: true })
  }
}

