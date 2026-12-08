/**
 * Sign-in through the Wattstone Intranet ("Projects & reports" tile).
 *
 * The intranet's tile sends the browser to /api/auth/<company>/callback?ticket=…
 * This server exchanges the one-time ticket with the intranet (POST /api/sso/exchange,
 * audience "reports", secret INTRANET_SSO_SECRET) and gets the person back with their
 * permissions:
 *   reports.manage → owner (can do everything, manages people)
 *   reports.view   → member (what they may do is set on the People page, src/people.js)
 * Who may open the workspace is managed in the intranet: give someone the permission there.
 * The session is a signed cookie (12 h); permissions are looked up on every request.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { config } from './config.js'

export const COOKIE = 'report_session'
const MAX_AGE = 12 * 60 * 60

export const ssoConfigured = () => Boolean(config.intranet.url && config.intranet.ssoSecret)
export const launchUrl = () => `${config.intranet.url}/api/sso/launch?app=reports`

function secret() {
  // Separate secret if given; otherwise derived from the SSO secret
  return config.intranet.sessionSecret || createHmac('sha256', config.intranet.ssoSecret).update('report-session').digest('hex')
}
const sign = (data) => createHmac('sha256', secret()).update(data).digest('base64url')

const ROLES = { owner: 'owner', member: 'member', edit: 'owner', view: 'member' } // edit/view: sessions from before

export function makeSession({ id, name, role }, now = Date.now()) {
  const data = Buffer.from(JSON.stringify({ id, name, role, exp: Math.floor(now / 1000) + MAX_AGE })).toString('base64url')
  return `${data}.${sign(data)}`
}

export function readSession(cookieHeader, now = Date.now()) {
  if (!ssoConfigured() || !cookieHeader) return null
  const raw = cookieHeader.split(';').map(s => s.trim()).find(s => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
  if (!raw) return null
  const [data, sig] = raw.split('.')
  if (!data || !sig) return null
  const want = Buffer.from(sign(data)); const got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  try {
    const s = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'))
    if (!s.exp || s.exp * 1000 < now || !ROLES[s.role]) return null
    return { id: String(s.id), name: String(s.name || ''), role: ROLES[s.role] }
  } catch { return null }
}

export function sessionCookie(value, maxAge = MAX_AGE) {
  const secure = config.publicUrl.startsWith('https://') ? '; Secure' : ''
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
}

/** Exchanges the intranet's one-time ticket. → { id, name, email, role } or throws { status, message } */
export async function exchangeTicket(ticket, fetchImpl = fetch) {
  if (!ssoConfigured()) throw Object.assign(new Error('Intranet sign-in is not set up'), { status: 404 })
  if (!ticket || ticket.length > 200) throw Object.assign(new Error('Missing ticket'), { status: 400 })
  const res = await fetchImpl(`${config.intranet.url}/api/sso/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.intranet.ssoSecret}` },
    body: JSON.stringify({ audience: 'reports', ticket }),
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw Object.assign(new Error('The intranet did not accept the sign-in. Please open the tile again.'), { status: 401 })
  const user = await res.json()
  const perms = Array.isArray(user.permissions) ? user.permissions : []
  if (!perms.includes('reports.view') && !perms.includes('reports.manage')) {
    throw Object.assign(new Error('You have no access to this workspace. Ask the owner to share it with you in the intranet.'), { status: 403 })
  }
  return {
    id: String(user.subject), name: user.displayName || user.email || '', email: user.email || '',
    role: perms.includes('reports.manage') ? 'owner' : 'member',
  }
}

/** Blocks cross-site writes with a session cookie (defence in depth besides SameSite=Lax). */
export function sameOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return true
  try { return new URL(origin).origin === new URL(config.publicUrl).origin } catch { return false }
}
