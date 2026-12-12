import { UserSchema } from '#database/schema'
import hash from '@adonisjs/core/services/hash'
import { compose } from '@adonisjs/core/helpers'
import { withAuthFinder } from '@adonisjs/auth/mixins/lucid'
import { DbAccessTokensProvider } from '@adonisjs/auth/access_tokens'

/**
 * A person signed in with Google. `googleSub` (Google's stable account id) is
 * the login key; `password` holds a random hash nobody knows (the column is
 * NOT NULL). `isBlocked` is set from the admin panel and checked on every
 * authenticated request and socket connection.
 *
 * `accessTokens` backs the `api` guard: the app sends `Authorization: Bearer`.
 */
export default class User extends compose(UserSchema, withAuthFinder(hash)) {
  static accessTokens = DbAccessTokensProvider.forModel(User)

  /** Display name: the Google name, else the part of the email before `@`. */
  get displayName(): string {
    return this.fullName?.trim() || this.email.split('@')[0]
  }

  /**
   * Get the user's initials from their full name or email.
   */
  get initials() {
    const [first, last] = this.fullName ? this.fullName.split(' ') : this.email.split('@')
    if (first && last) {
      return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase()
    }
    return `${first.slice(0, 2)}`.toUpperCase()
  }

  /** Public shape sent to clients. Never includes the password or tokens. */
  toPublic() {
    return {
      id: this.id,
      name: this.displayName,
      email: this.email,
      avatarUrl: this.avatarUrl,
      // Saved preferences (null = never chosen): they follow the account to
      // every device, and notifications are written in `lang`.
      lang: this.lang === 'ar' || this.lang === 'en' ? this.lang : null,
      theme: this.theme === 'light' || this.theme === 'dark' ? this.theme : null,
    }
  }
}
