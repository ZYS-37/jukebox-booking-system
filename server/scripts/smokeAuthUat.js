require('dotenv').config({ quiet: true })
const crypto = require('crypto')
const request = require('supertest')
const { pool } = require('../db')
const app = require('../index')
const { requireUatEnvironment, parseTelegramId } = require('./uatGuard')

function signedInitData(id, token, username = null) {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: Number(id), first_name: 'UAT', ...(username ? { username } : {}) })
  }
  const checkString = Object.entries(fields).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`).join('\n')
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = crypto.createHmac('sha256', secret).update(checkString).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}

async function smokeAuthUat() {
  requireUatEnvironment()
  const id = parseTelegramId(process.env.UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID, 'UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID')
  const token = process.env.TELEGRAM_BOT_TOKEN
  const origin = process.env.PUBLIC_APP_URL
  if (!token || !origin) throw new Error('Set TELEGRAM_BOT_TOKEN and PUBLIC_APP_URL.')
  const initData = signedInitData(id, token)
  let cookie, tokenHash
  try {
    const start = await request(app).get('/api/auth/telegram/login')
    const destination = new URL(start.headers.location || 'http://invalid.local')
    if (start.status !== 302 || destination.origin !== 'https://oauth.telegram.org' ||
        !destination.searchParams.get('state') || !destination.searchParams.get('nonce') ||
        destination.searchParams.get('code_challenge_method') !== 'S256') {
      throw new Error(`OIDC start smoke failed with HTTP ${start.status}.`)
    }
    const login = await request(app).post('/api/auth/telegram/miniapp').set('Origin', origin).send({ initData })
    if (login.status !== 200 || login.body.user?.telegram_id !== id || login.body.user?.status !== 'approved') {
      throw new Error(`Mini App login smoke failed with HTTP ${login.status}.`)
    }
    cookie = login.headers['set-cookie']?.find(value => value.startsWith('jb_session='))?.split(';')[0]
    if (!cookie) throw new Error('Session cookie was not set.')
    tokenHash = crypto.createHash('sha256').update(cookie.slice('jb_session='.length)).digest('hex')
    const session = await request(app).get('/api/session').set('Cookie', cookie)
    if (session.status !== 200 || session.body.user?.telegram_id !== id) {
      throw new Error(`Session lookup smoke failed with HTTP ${session.status}.`)
    }
    const logout = await request(app).post('/api/logout').set('Origin', origin).set('Cookie', cookie)
    if (logout.status !== 204) throw new Error(`Logout smoke failed with HTTP ${logout.status}.`)
    const afterLogout = await request(app).get('/api/session').set('Cookie', cookie)
    if (afterLogout.body.authenticated !== false) throw new Error('Session remained active after logout.')
    if (process.env.CI === 'true' && process.env.AUTH_SMOKE_ONBOARDING === 'true') {
      const missingHandle = await request(app).post('/api/auth/telegram/miniapp').set('Origin', origin)
        .send({ initData: signedInitData('900000098', token) })
      const missingCookie = missingHandle.headers['set-cookie']?.find(value => value.startsWith('jb_session='))?.split(';')[0]
      if (missingHandle.status !== 200 || !missingCookie) throw new Error('No-handle account setup failed.')
      const noHandleSubmission = await request(app).post('/api/onboarding').set('Origin', origin).set('Cookie', missingCookie)
        .send({ display_name: 'No Handle' })
      if (noHandleSubmission.status !== 409) throw new Error('No-handle application was accepted.')
      const testId = '900000099'
      const first = await request(app).post('/api/auth/telegram/miniapp').set('Origin', origin)
        .send({ initData: signedInitData(testId, token, 'ci_resident') })
      if (first.status !== 200 || first.body.user?.status !== 'onboarding') {
        throw new Error(`New user onboarding smoke failed with HTTP ${first.status}.`)
      }
      const newCookie = first.headers['set-cookie']?.find(value => value.startsWith('jb_session='))?.split(';')[0]
      if (!newCookie) throw new Error('New user session cookie was not set.')
      const submitted = await request(app).post('/api/onboarding').set('Origin', origin).set('Cookie', newCookie)
        .send({ display_name: 'CI Resident' })
      if (submitted.status !== 200 || submitted.body.user?.status !== 'pending') {
        throw new Error(`Profile submission smoke failed with HTTP ${submitted.status}.`)
      }
      const again = await request(app).post('/api/onboarding').set('Origin', origin).set('Cookie', newCookie)
        .send({ display_name: 'CI Resident' })
      if (again.status !== 409) throw new Error('Duplicate profile submission was accepted.')
      const rows = await pool.query(
        `SELECT COUNT(*)::int AS total FROM approval_requests
         WHERE user_id = $1 AND status = 'pending'`, [first.body.user.id]
      )
      if (rows.rows[0].total !== 1) throw new Error('Approval request was not created exactly once.')
      const outbox = await pool.query(
        `SELECT COUNT(*)::int AS total FROM outbox_events
         WHERE deduplication_key IN (
           SELECT 'approval-request:' || id FROM approval_requests WHERE user_id = $1
         )`, [first.body.user.id]
      )
      if (outbox.rows[0].total !== 1) throw new Error('Approval outbox event was not created exactly once.')
    }
    console.log('UAT OIDC start, Mini App auth, session lookup, and logout passed.')
  } finally {
    if (tokenHash) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash])
    await pool.end()
  }
}

smokeAuthUat().catch(error => { console.error(error.message); process.exitCode = 1 })
