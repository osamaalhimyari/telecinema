import { lookup } from 'node:dns/promises'
import net from 'node:net'

/**
 * In-app browser proxy — helpers.
 *
 * The app's Browser screen loads pages through this server so sites see the
 * server's IP. Every proxied url lives under one path that keeps the target's
 * scheme + host in it, so relative links resolve naturally:
 *
 *   https://example.com/a/b?x=1  <->  /browse/p/https/example.com/a/b?x=1
 *
 * HTML and CSS are rewritten so their links stay on the proxy; a small script
 * injected into each page patches fetch / XHR / window.open / history for
 * links that pages build in JavaScript. Other bodies (images, video, JS) are
 * streamed through unchanged.
 */

export const PROXY_PREFIX = '/browse/p/'

/** Name of the cookie that carries the access key (set by /browse/start). */
export const KEY_COOKIE = 'wpb_key'

/** Site cookies are stored under this prefix so ours are never forwarded. */
export const SITE_COOKIE_PREFIX = 'bp_'

/** `https://host/path?q` → `/browse/p/https/host/path?q`. */
export function toProxy(absolute: string): string {
  const u = new URL(absolute)
  return `${PROXY_PREFIX}${u.protocol.slice(0, -1)}/${u.host}${u.pathname}${u.search}${u.hash}`
}

/** The proxied path (after `/browse/p/`) back to the real url, or null. */
export function fromProxyPath(rest: string): URL | null {
  const m = rest.match(/^(https?)\/([^/?#]+)(.*)$/i)
  if (!m) return null
  try {
    const path = m[3] && !m[3].startsWith('/') ? `/${m[3]}` : m[3] || '/'
    return new URL(`${m[1].toLowerCase()}://${m[2]}${path}`)
  } catch {
    return null
  }
}

/**
 * Resolves `raw` against `base` and returns its proxied form, or the input
 * untouched when it is not a web link (anchors, data:, javascript:, mailto:…)
 * or is already proxied.
 */
export function rewriteUrl(raw: string, base: URL): string {
  const value = raw.trim()
  if (!value) return raw
  if (/^(#|data:|javascript:|mailto:|tel:|blob:|about:|sms:|intent:)/i.test(value)) return raw
  if (value.startsWith(PROXY_PREFIX)) return raw
  try {
    const abs = new URL(decodeEntities(value), base)
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return raw
    return toProxy(abs.href)
  } catch {
    return raw
  }
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&#38;/g, '&').replace(/&#x26;/gi, '&')
}

/* ------------------------------------------------------------------------ */
/* SSRF guard — never let the proxy reach the server's own network.          */
/* ------------------------------------------------------------------------ */

/**
 * Addresses the proxy must never reach. A BlockList also matches IPv4-mapped
 * IPv6 in any spelling (`::ffff:127.0.0.1` and `::ffff:7f00:1`).
 */
const PRIVATE = new net.BlockList()
for (const [addr, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  PRIVATE.addSubnet(addr, bits, 'ipv4')
}
for (const [addr, bits] of [
  ['::', 127], // :: and ::1
  ['64:ff9b::', 96], // NAT64
  ['2002::', 16], // 6to4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link local
  ['ff00::', 8], // multicast
] as const) {
  PRIVATE.addSubnet(addr, bits, 'ipv6')
}

function isPrivateIp(ip: string): boolean {
  const family = net.isIP(ip)
  if (family === 0) return true
  return PRIVATE.check(ip, family === 6 ? 'ipv6' : 'ipv4')
}

/** True when the host resolves only to public addresses. */
export async function isPublicHost(hostname: string): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false
  if (net.isIP(host)) return !isPrivateIp(host)
  try {
    const addrs = await lookup(host, { all: true })
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address))
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------------ */
/* Body rewriting                                                            */
/* ------------------------------------------------------------------------ */

const URL_ATTRS = 'href|src|action|poster|formaction|background|data-src|data-href|data-url|data-original|data-lazy-src'

/**
 * Decodes a text body with the charset the site declared (the header, else a
 * `<meta charset>` / `@charset` near the top), so pages that are not UTF-8
 * (windows-1256 Arabic sites) are not garbled. The result is sent as UTF-8.
 */
export function decodeText(bytes: Uint8Array, contentType: string): string {
  let charset = contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]
  if (!charset) {
    const head = Buffer.from(bytes.subarray(0, 2048)).toString('latin1')
    charset =
      head.match(/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i)?.[1] ?? head.match(/@charset\s+["']([\w-]+)/i)?.[1]
  }
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

/** Rewrites `url(...)` and `@import "..."` in CSS. */
export function rewriteCss(css: string, base: URL): string {
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (_m, q, u) => `url(${q}${rewriteUrl(u, base)}${q})`)
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (_m, q, u) => `@import ${q}${rewriteUrl(u, base)}${q}`)
}

function rewriteSrcset(value: string, base: URL): string {
  return value
    .split(',')
    .map((part) => {
      const bits = part.trim().split(/\s+/)
      if (!bits[0]) return part
      bits[0] = rewriteUrl(bits[0], base)
      return bits.join(' ')
    })
    .join(', ')
}

/**
 * Rewrites an HTML document so every static link stays on the proxy, drops
 * Subresource-Integrity (rewritten CSS would fail it) and injects the client
 * patch script at the top of the document.
 */
export function rewriteHtml(html: string, pageUrl: URL): string {
  // Honour a <base href>, then point it at the proxied base.
  let base = pageUrl
  const baseMatch = html.match(/<base\s[^>]*href\s*=\s*["']([^"']+)["']/i)
  if (baseMatch) {
    try {
      base = new URL(decodeEntities(baseMatch[1]), pageUrl)
    } catch {}
  }

  const attrRe = new RegExp(`(\\s(?:${URL_ATTRS}))(\\s*=\\s*)("([^"]*)"|'([^']*)'|([^\\s>"']+))`, 'gi')
  let out = html.replace(attrRe, (_m, name, eq, _whole, dq, sq, bare) => {
    const value = dq ?? sq ?? bare ?? ''
    const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '"'
    return `${name}${eq}${quote}${rewriteUrl(value, base)}${quote}`
  })

  out = out.replace(/(\s(?:srcset|data-srcset|imagesrcset))(\s*=\s*)(["'])([^"']*)\3/gi, (_m, n, eq, q, v) => {
    return `${n}${eq}${q}${rewriteSrcset(v, base)}${q}`
  })

  // <meta http-equiv="refresh" content="0;url=...">
  out = out.replace(/(<meta[^>]+content\s*=\s*["']\s*\d+\s*;\s*url\s*=\s*)([^"'>]+)/gi, (_m, pre, u) => {
    return `${pre}${rewriteUrl(u, base)}`
  })

  // Inline <style> blocks and style="" attributes.
  out = out.replace(/(<style[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, a, css, b) => a + rewriteCss(css, base) + b)
  out = out.replace(/(\sstyle\s*=\s*")([^"]*)(")/gi, (_m, a, css, b) => a + rewriteCss(css, base) + b)

  out = out.replace(/\sintegrity\s*=\s*("[^"]*"|'[^']*')/gi, '')

  const script = clientPatch(pageUrl)
  if (/<head[^>]*>/i.test(out)) return out.replace(/<head[^>]*>/i, (h) => h + script)
  if (/<html[^>]*>/i.test(out)) return out.replace(/<html[^>]*>/i, (h) => h + script)
  return script + out
}

/**
 * Runs first on every proxied page: routes the URLs the page builds in
 * JavaScript (fetch, XHR, window.open, history, dynamically added links)
 * through the proxy as well.
 */
function clientPatch(pageUrl: URL): string {
  const page = JSON.stringify(pageUrl.href)
  return `<script>(function(){
var P=${JSON.stringify(PROXY_PREFIX)},PAGE=${page};
function px(u){try{if(u==null)return u;var s=String(u);if(/^(#|data:|javascript:|blob:|about:|mailto:|tel:)/i.test(s))return u;
if(s.indexOf(P)===0||s.indexOf(location.origin+P)===0)return u;var a=new URL(s,PAGE);
if(a.origin===location.origin){a=new URL(a.pathname+a.search+a.hash,PAGE)}
if(!/^https?:$/.test(a.protocol))return u;return P+a.protocol.slice(0,-1)+'/'+a.host+a.pathname+a.search+a.hash}catch(e){return u}}
window.__wpbPx=px;
var of=window.fetch;if(of)window.fetch=function(i,o){if(typeof i==='string'||i instanceof URL)i=px(i);else if(i&&i.url){try{i=new Request(px(i.url),i)}catch(e){}}return of.call(this,i,o)};
var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){arguments[1]=px(u);return xo.apply(this,arguments)};
var wo=window.open;window.open=function(u){arguments[0]=px(u);return wo.apply(window,arguments)};
['pushState','replaceState'].forEach(function(k){var f=history[k];history[k]=function(s,t,u){if(u!=null)u=px(u);return f.call(history,s,t,u)}});
var A=['href','src','action','poster'];
function fix(el){if(!el||el.nodeType!==1)return;A.forEach(function(n){var v=el.getAttribute&&el.getAttribute(n);if(v){var r=px(v);if(r!==v)el.setAttribute(n,r)}})}
new MutationObserver(function(ms){ms.forEach(function(m){if(m.type==='attributes')fix(m.target);else m.addedNodes.forEach(function(n){fix(n);if(n.querySelectorAll)n.querySelectorAll('[href],[src],[action],[poster]').forEach(fix)})})})
.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:A});
function real(u){try{var a=new URL(u,location.href);if(a.pathname.indexOf(P)!==0)return a.href;var r=a.pathname.slice(P.length),i=r.indexOf('/');return r.slice(0,i)+'://'+r.slice(i+1)+a.search+a.hash}catch(e){return u}}
var VID=/\.(mp4|m4v|mkv|webm|mov|avi|wmv|flv|ts|m3u8|3gp)$/i;
function toApp(kind,u,name){if(!u||/^(blob:|data:|javascript:)/i.test(u)||!window.WPB||!WPB.postMessage)return false;
WPB.postMessage(JSON.stringify({kind:kind,url:real(u),name:name||'',title:document.title}));return true}
document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a)return;
var r=real(a.href),p='';try{p=new URL(r).pathname}catch(x){}
if((a.hasAttribute('download')||VID.test(p))&&toApp('video',a.href,a.getAttribute('download')||decodeURIComponent(p.split('/').pop()||''))){e.preventDefault();e.stopPropagation()}},true);
document.addEventListener('contextmenu',function(e){var t=e.target;if(!t||!t.closest)return;var v=t.closest('video'),a=t.closest('a[href]'),u=null;
if(v){u=v.currentSrc||v.src;if(!u||/^blob:/.test(u)){var s=v.querySelector('source[src]');u=s?s.src:u}}
if(!u&&a)u=a.href;if(!u&&t.tagName==='IMG')u=t.currentSrc||t.src;
if(u&&toApp(v?'video':'link',u)){e.preventDefault()}},true);
})();</script>`
}

/* ------------------------------------------------------------------------ */
/* Cookies                                                                   */
/* ------------------------------------------------------------------------ */

/**
 * A site's Set-Cookie rewritten for our origin: name prefixed (so only site
 * cookies are forwarded back), scoped to that site's proxied path, and stripped
 * of Domain / Secure / SameSite which no longer apply.
 */
export function rewriteSetCookie(raw: string, target: URL, secure: boolean): string | null {
  const parts = raw.split(';').map((p) => p.trim())
  const first = parts.shift()
  if (!first || !first.includes('=')) return null
  const eq = first.indexOf('=')
  const name = first.slice(0, eq).trim()
  const value = first.slice(eq + 1)
  let path = '/'
  const keep: string[] = []
  for (const attr of parts) {
    const lower = attr.toLowerCase()
    if (lower.startsWith('path=')) path = attr.slice(5) || '/'
    else if (lower.startsWith('domain=') || lower === 'secure' || lower.startsWith('samesite=') || lower === 'partitioned') continue
    else keep.push(attr)
  }
  const scoped = `${PROXY_PREFIX}${target.protocol.slice(0, -1)}/${target.host}${path.startsWith('/') ? path : '/' + path}`
  const out = [`${SITE_COOKIE_PREFIX}${name}=${value}`, `Path=${scoped}`, ...keep, 'SameSite=Lax']
  if (secure) out.push('Secure')
  return out.join('; ')
}

/** Our origin's Cookie header → only the site cookies, prefix removed. */
export function siteCookies(header: string | undefined): string {
  if (!header) return ''
  return header
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c.startsWith(SITE_COOKIE_PREFIX))
    .map((c) => c.slice(SITE_COOKIE_PREFIX.length))
    .join('; ')
}
