import app from '@adonisjs/core/services/app'
import { readFileSync } from 'node:fs'
import { getSettingSync } from '#services/app_settings'

/**
 * Ad blocking for the in-app browser. Every request of a proxied page passes
 * through this server, so a request to a listed host is simply not made.
 *
 * The list is `resources/adblock/hosts.txt` (one host per line, `#` comments)
 * plus the hosts the admin adds in Settings → In-app browser. A host also
 * covers its subdomains: `doubleclick.net` blocks `ad.doubleclick.net`.
 */
let bundled: Set<string> | null = null

function parse(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.split('#')[0].trim().toLowerCase().replace(/^\.+|\.+$/g, ''))
    .filter((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h))
}

function bundledHosts(): Set<string> {
  if (!bundled) {
    try {
      bundled = new Set(parse(readFileSync(app.makePath('resources/adblock/hosts.txt'), 'utf8')))
    } catch {
      bundled = new Set()
    }
  }
  return bundled
}

/** True when ad blocking is on and [hostname] (or a parent domain) is listed. */
export function isAdHost(hostname: string): boolean {
  if (getSettingSync<boolean>('browser', 'ad_block') === false) return false
  const extra = new Set(parse((getSettingSync<string[]>('browser', 'ad_hosts') ?? []).join('\n')))
  const list = bundledHosts()
  const labels = hostname.toLowerCase().replace(/\.+$/, '').split('.')
  // Whole host first, then each parent: a.b.example.com → b.example.com → example.com.
  for (let i = 0; i < labels.length - 1; i++) {
    const h = labels.slice(i).join('.')
    if (list.has(h) || extra.has(h)) return true
  }
  return false
}
