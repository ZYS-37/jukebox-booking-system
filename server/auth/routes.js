const express = require('express')
const crypto = require('crypto')
const { withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')
const { verifyMiniAppData, verifyTelegramIdToken, exchangeTelegramCode } = require('./telegram')
const { sameOrigin } = require('./guards')
const { dispatchOutbox } = require('../outboxWorker')
const {
  FLOW_COOKIE, cookieSettings, publicUser, findOrCreateUser,
  createSession, readSession, revokeSession, signFlow, readFlow
} = require('./session')

const router = express.Router()
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next)
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next() })

function authConfig() {
  const { TELEGRAM_BOT_TOKEN: botToken, TELEGRAM_OIDC_CLIENT_ID: clientId,
    TELEGRAM_OIDC_CLIENT_SECRET: clientSecret, TELEGRAM_OIDC_REDIRECT_URI: redirectUri,
    SESSION_SECRET: sessionSecret } = process.env
  return { botToken, clientId, clientSecret, redirectUri, sessionSecret }
}

router.post('/auth/telegram/miniapp', sameOrigin, asyncRoute(async (req, res) => {
  const { botToken } = authConfig()
  if (!botToken) return res.status(503).json({ error: 'Telegram login is not configured.' })
  let identity
  try { identity = verifyMiniAppData(req.body?.initData, botToken) } catch {
    return res.status(401).json({ error: 'Telegram authentication failed.' })
  }
  const user = await findOrCreateUser(identity)
  if (['rejected', 'suspended'].includes(user.status)) {
    return res.status(403).json({ status: user.status })
  }
  await createSession(res, user)
  res.json({ authenticated: true, user: publicUser(user) })
}))

router.get('/auth/telegram/login', asyncRoute(async (req, res) => {
  const { clientId, clientSecret, redirectUri, sessionSecret } = authConfig()
  if (!clientId || !clientSecret || !redirectUri || !sessionSecret) {
    return res.status(503).json({ error: 'Telegram web login is not configured.' })
  }
  const flow = {
    state: crypto.randomBytes(24).toString('base64url'),
    nonce: crypto.randomBytes(24).toString('base64url'),
    verifier: crypto.randomBytes(32).toString('base64url'),
    createdAt: Date.now()
  }
  res.cookie(FLOW_COOKIE, signFlow(flow, sessionSecret), cookieSettings(5 * 60 * 1000))
  const url = new URL('https://oauth.telegram.org/auth')
  url.search = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
    scope: 'openid profile', state: flow.state, nonce: flow.nonce,
    code_challenge: crypto.createHash('sha256').update(flow.verifier).digest('base64url'),
    code_challenge_method: 'S256'
  }).toString()
  res.redirect(302, url.toString())
}))

router.get('/auth/telegram/callback', asyncRoute(async (req, res) => {
  const { clientId, clientSecret, redirectUri, sessionSecret } = authConfig()
  const flow = readFlow(req, sessionSecret)
  res.clearCookie(FLOW_COOKIE, cookieSettings(0))
  if (!flow || !clientId || !clientSecret || !redirectUri ||
      typeof req.query.state !== 'string' || req.query.state !== flow.state ||
      typeof req.query.code !== 'string' || !req.query.code || req.query.error) {
    return res.redirect(302, '/?auth_error=telegram_login_failed')
  }
  try {
    const token = await exchangeTelegramCode(req.query.code, flow.verifier, redirectUri, clientId, clientSecret)
    const identity = await verifyTelegramIdToken(token, clientId, flow.nonce)
    const user = await findOrCreateUser(identity)
    if (['rejected', 'suspended'].includes(user.status)) {
      return res.redirect(302, `/?account_status=${user.status}`)
    }
    await createSession(res, user)
    return res.redirect(302, '/')
  } catch (error) {
    console.error('Telegram OIDC login failed:', error.message)
    return res.redirect(302, '/?auth_error=telegram_login_failed')
  }
}))

router.get('/session', asyncRoute(async (req, res) => {
  const session = await readSession(req)
  if (session?.blocked) return res.json({ authenticated: false, status: session.blocked })
  if (!session) return res.json({ authenticated: false })
  res.json({ authenticated: true, user: publicUser(session.user) })
}))

router.get('/me', asyncRoute(async (req, res) => {
  const session = await readSession(req)
  if (!session?.user) return res.status(401).json({ error: 'Authentication required.' })
  res.json({ user: publicUser(session.user) })
}))

router.post('/logout', sameOrigin, asyncRoute(async (req, res) => {
  await revokeSession(req, res)
  res.status(204).end()
}))

router.post('/onboarding', sameOrigin, asyncRoute(async (req, res) => {
  const session = await readSession(req)
  if (!session?.user) return res.status(401).json({ error: 'Authentication required.' })
  const displayName = typeof req.body?.display_name === 'string' ? req.body.display_name.trim().replace(/\s+/g, ' ') : ''
  if (displayName.length < 2 || displayName.length > 80) {
    return res.status(400).json({ error: 'Enter a display name of 2–80 characters.' })
  }
  const user = await withTransaction(async client => {
    const locked = await client.query('SELECT status, telegram_username FROM users WHERE id = $1 FOR UPDATE', [session.user.id])
    if (locked.rows[0]?.status !== 'onboarding') return null
    if (!locked.rows[0].telegram_username) return { missingHandle: true }
    const updated = await client.query(
      `UPDATE users SET display_name = $1, status = 'pending', updated_at = NOW()
       WHERE id = $2 RETURNING id, telegram_user_id, telegram_username, display_name, role, status, is_mr_certified`,
      [displayName, session.user.id]
    )
    const request = await client.query(
      `INSERT INTO approval_requests (user_id, status) VALUES ($1, 'pending') RETURNING id`,
      [session.user.id]
    )
    await appendOutboxEvent(client, {
      type: 'user.approval_requested', aggregateId: session.user.id,
      deduplicationKey: `approval-request:${request.rows[0].id}`,
      payload: { requestId: request.rows[0].id }
    })
    return updated.rows[0]
  })
  if (!user) return res.status(409).json({ error: 'Profile already submitted.' })
  if (user.missingHandle) return res.status(409).json({ error: 'Set a public Telegram username and reopen the app.' })
  await dispatchOutbox({ limit: 8 }).catch(error => console.error('Immediate outbox dispatch failed:', error))
  res.json({ user: publicUser(user) })
}))

module.exports = router
