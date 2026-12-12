import type { HttpContext } from '@adonisjs/core/http'
import { revokeWebSocketToken } from '#services/web_socket_token'
import User from '#models/user'
import Group from '#models/group'
import GroupMember from '#models/group_member'
import { verifyGoogleIdToken, GoogleAuthError } from '#services/google_auth'
import { upsertGoogleUser } from '#controllers/api/auth_api_controller'
import { forgetUser } from '#services/access'
import { getSetting } from '#services/app_settings'
import { normalizeLang, translator } from '#services/i18n'
import AppVersion from '#models/app_version'
import { roomFromShareToken } from '#services/room_share'

/**
 * Website sign-in with Google (Google Identity Services button). Same token
 * verification as the app; the website keeps a normal session afterwards.
 */
export default class WebAuthController {
  /** POST /auth/google { credential } — the GIS button posts the ID token here. */
  async google({ request, response, auth, session }: HttpContext) {
    const credential = String(request.input('credential') ?? '')
    if (credential.length < 20) return response.status(422).json({ error: 'Missing Google credential.' })

    let identity
    try {
      identity = await verifyGoogleIdToken(credential)
    } catch (error) {
      const code = error instanceof GoogleAuthError ? error.code : 'google_token_invalid'
      const message =
        code === 'google_not_configured'
          ? 'Google sign-in is not configured yet.'
          : 'Google sign-in failed. Please try again.'
      return response.status(code === 'google_not_configured' ? 503 : 401).json({ error: message })
    }

    const user = await upsertGoogleUser(identity)
    if (user.isBlocked) return response.status(403).json({ error: 'Your account is blocked.' })

    await auth.use('web').login(user)
    // When this website session signed in (an admin "sign out everywhere"
    // later than this ends it — see silent auth).
    session.put('auth_at', Date.now())
    // Only same-site paths, never `//host` or absolute URLs (open redirect).
    const next = String(request.input('next') ?? '')
    const safe = next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/'
    return response.json({ redirectTo: safe })
  }

  /** POST /logout */
  async logout({ auth, response, session }: HttpContext) {
    await revokeWebSocketToken(session)
    await auth.use('web').logout()
    return response.redirect('/')
  }

  /**
   * GET /join/:code — a group invite link. Signed-in website users join right
   * away; everyone else sees a page to open the app or sign in. The app opens
   * this same URL as an app link when installed.
   */
  async join({ params, view, auth, session, request, response }: HttpContext) {
    const code = String(params.code ?? '')
    const group = await Group.query().where('invite_code', code).first()
    const user = (auth.use('web').user as User | undefined) ?? null

    if (group && user) {
      const existing = await GroupMember.query().where({ group_id: group.id, user_id: user.id }).first()
      if (!existing) {
        await GroupMember.create({ groupId: group.id, userId: user.id, role: 'member' })
        forgetUser(user.id)
      }
      const t = translator(normalizeLang(request.plainCookie('wp_lang', { encoded: false })))
      session.flash('success', t('web.joinedGroup', { name: group.name }))
      return response.redirect('/')
    }

    return view.render('pages/join', {
      valid: !!group,
      groupName: group?.name ?? null,
      code,
      googleClientId: await getSetting<string>('google', 'web_client_id'),
      user,
      latestApp: await AppVersion.latestPublished(),
    })
  }

  /**
   * GET /r/:token — a copy-room share link. Signed-in users pick one of their
   * groups and get their own copy (share_room.js, via /api/rooms/shared/*);
   * everyone else signs in with Google and comes back here. The app opens the
   * same URL as an app link when installed.
   */
  async shareRoom({ params, view, auth }: HttpContext) {
    const token = String(params.token ?? '')
    const room = await roomFromShareToken(token)
    const web = auth.use('web')
    const user = ((await web.check()) ? web.user : null) as User | null
    return view.render('pages/share_room', {
      valid: !!room,
      roomName: room?.name ?? null,
      token,
      googleClientId: await getSetting<string>('google', 'web_client_id'),
      user: user && !user.isBlocked ? user : null,
      latestApp: await AppVersion.latestPublished(),
    })
  }
}
