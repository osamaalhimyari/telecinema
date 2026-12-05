import { OAuth2Client } from 'google-auth-library'
import { getSetting } from '#services/app_settings'

/**
 * Verifies a Google ID token sent by the app (or the website button) and
 * returns the identity in it. Only data from a verified token is trusted —
 * never a name/email the client sends alongside.
 *
 * Checks: Google signature + expiry (library), issuer, audience is one of the
 * admin-configured client IDs, and a verified email.
 */

export interface GoogleIdentity {
  sub: string
  email: string
  name: string | null
  picture: string | null
}

export class GoogleAuthError extends Error {
  constructor(public code: 'google_not_configured' | 'google_token_invalid') {
    super(code)
  }
}

const client = new OAuth2Client()

export async function verifyGoogleIdToken(idToken: string): Promise<GoogleIdentity> {
  const audiences = await getSetting<string[]>('google', 'client_ids')
  if (!audiences.length) throw new GoogleAuthError('google_not_configured')

  let payload
  try {
    const ticket = await client.verifyIdToken({ idToken, audience: audiences })
    payload = ticket.getPayload()
  } catch {
    throw new GoogleAuthError('google_token_invalid')
  }

  if (
    !payload ||
    !payload.sub ||
    !payload.email ||
    payload.email_verified !== true ||
    (payload.iss !== 'accounts.google.com' && payload.iss !== 'https://accounts.google.com')
  ) {
    throw new GoogleAuthError('google_token_invalid')
  }

  return {
    sub: payload.sub,
    email: payload.email.toLowerCase(),
    name: payload.name ?? null,
    picture: payload.picture ?? null,
  }
}
