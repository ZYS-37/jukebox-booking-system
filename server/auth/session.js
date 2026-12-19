const crypto = require('crypto')
const { pool } = require('../db')

const SESSION_COOKIE = 'jb_session'
const FLOW_COOKIE = 'jb_oidc_flow'
const SESSION_DAYS = 30

function cookieValue(req, name) {
  const item = (req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`))
  return item ? item.slice(name.length + 1) : null
}

function cookieSettings(maxAge) {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge }
}

function sessionHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function publicUser(row) {
  return {
    id: row.id,
    telegram_id: String(row.telegram_user_id),
    username: row.telegram_username,
    display_name: row.display_name,
    role: row.role,
    status: row.status,
    is_mr_certified: row.is_mr_certified
  }
}

async function findOrCreateUser(identity) {
  const result = await pool.query(
    `INSERT INTO users (telegram_user_id, telegram_username, display_name, status)
     VALUES ($1, $2, $3, 'onboarding')
     ON CONFLICT (telegram_user_id) DO UPDATE
       SET telegram_username = COALESCE(EXCLUDED.telegram_username, users.telegram_username),
           updated_at = NOW()
     RETURNING id, telegram_user_id, telegram_username, display_name, role, status, is_mr_certified`,
    [identity.telegramId, identity.username, identity.name]
  )
  return result.rows[0]
}

async function createSession(res, user) {
  const token = crypto.randomBytes(32).toString('base64url')
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '30 days')`,
    [user.id, sessionHash(token)]
  )
  res.cookie(SESSION_COOKIE, token, cookieSettings(SESSION_DAYS * 24 * 60 * 60 * 1000))
}

async function readSession(req) {
  const token = cookieValue(req, SESSION_COOKIE)
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null
  const session = await pool.query(
    `UPDATE sessions SET last_used_at = NOW()
     WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()
       AND (last_used_at IS NULL OR last_used_at > NOW() - INTERVAL '7 days')
     RETURNING id, user_id`,
    [sessionHash(token)]
  )
  if (!session.rows[0]) return null
  const user = await pool.query(
    `SELECT id, telegram_user_id, telegram_username, display_name, role, status, is_mr_certified
     FROM users WHERE id = $1`,
    [session.rows[0].user_id]
  )
  if (!user.rows[0]) return null
  if (['suspended', 'rejected'].includes(user.rows[0].status)) {
    await pool.query('UPDATE sessions SET revoked_at = NOW() WHERE id = $1', [session.rows[0].id])
    return { blocked: user.rows[0].status }
  }
  return { user: user.rows[0], sessionId: session.rows[0].id }
}

async function revokeSession(req, res) {
  const token = cookieValue(req, SESSION_COOKIE)
  if (token) await pool.query('UPDATE sessions SET revoked_at = NOW() WHERE token_hash = $1', [sessionHash(token)])
  res.clearCookie(SESSION_COOKIE, cookieSettings(0))
}

function signFlow(flow, secret) {
  const value = Buffer.from(JSON.stringify(flow)).toString('base64url')
  const signature = crypto.createHmac('sha256', secret).update(value).digest('base64url')
  return `${value}.${signature}`
}

function readFlow(req, secret) {
  const cookie = cookieValue(req, FLOW_COOKIE)
  if (!cookie || !secret || cookie.length > 4096) return null
  const parts = cookie.split('.')
  if (parts.length !== 2) return null
  const expected = crypto.createHmac('sha256', secret).update(parts[0]).digest()
  let signature
  try { signature = Buffer.from(parts[1], 'base64url') } catch { return null }
  if (signature.length !== expected.length || !crypto.timingSafeEqual(signature, expected)) return null
  let flow
  try { flow = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) } catch { return null }
  if (!Number.isSafeInteger(flow.createdAt) || Date.now() - flow.createdAt > 5 * 60 * 1000 || Date.now() < flow.createdAt - 30000) return null
  return flow
}

module.exports = {
  SESSION_COOKIE, FLOW_COOKIE, cookieSettings, publicUser,
  findOrCreateUser, createSession, readSession, revokeSession, signFlow, readFlow
}
