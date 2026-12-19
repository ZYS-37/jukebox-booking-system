const crypto = require('crypto')

const TELEGRAM_ISSUER = 'https://oauth.telegram.org'
const MAX_TELEGRAM_ID = Number.MAX_SAFE_INTEGER
let cachedKeys = null
let keysExpiresAt = 0

function telegramId(value) {
  if (typeof value === 'string' && !/^[1-9]\d*$/.test(value)) {
    throw new Error('Invalid Telegram user ID.')
  }
  const id = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(id) || id <= 0 || id > MAX_TELEGRAM_ID) {
    throw new Error('Invalid Telegram user ID.')
  }
  return String(id)
}

function verifyMiniAppData(raw, botToken, now = Date.now()) {
  if (typeof raw !== 'string' || !raw || raw.length > 16384 || !botToken) {
    throw new Error('Invalid Mini App authentication data.')
  }
  const pairs = [...new URLSearchParams(raw).entries()]
  if (new Set(pairs.map(([key]) => key)).size !== pairs.length) {
    throw new Error('Duplicate Mini App fields.')
  }
  const data = new Map(pairs)
  const hash = data.get('hash')
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) throw new Error('Missing Mini App signature.')

  const checkString = pairs
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest()
  const actual = crypto.createHmac('sha256', secret).update(checkString).digest()
  if (!crypto.timingSafeEqual(actual, Buffer.from(hash, 'hex'))) {
    throw new Error('Invalid Mini App signature.')
  }

  const authDate = Number(data.get('auth_date'))
  const age = Math.floor(now / 1000) - authDate
  if (!Number.isSafeInteger(authDate) || age < -30 || age > 300) {
    throw new Error('Mini App authentication data expired.')
  }
  let user
  try { user = JSON.parse(data.get('user')) } catch { throw new Error('Missing Mini App user.') }
  return {
    telegramId: telegramId(user.id),
    username: typeof user.username === 'string' ? user.username.slice(0, 64) : null,
    name: [user.first_name, user.last_name].filter(value => typeof value === 'string').join(' ').trim().slice(0, 80) || 'Telegram user'
  }
}

function base64urlJson(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
}

async function telegramKeys() {
  if (cachedKeys && Date.now() < keysExpiresAt) return cachedKeys
  const response = await fetch(`${TELEGRAM_ISSUER}/.well-known/jwks.json`, { signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw new Error('Telegram signing keys unavailable.')
  const body = await response.json()
  if (!Array.isArray(body.keys)) throw new Error('Invalid Telegram signing keys.')
  cachedKeys = body.keys
  keysExpiresAt = Date.now() + 60 * 60 * 1000
  return cachedKeys
}

async function verifyTelegramIdToken(token, clientId, nonce, keys = null, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 16384 || !clientId || !nonce) {
    throw new Error('Invalid Telegram ID token.')
  }
  const parts = token.split('.')
  if (parts.length !== 3) throw new Error('Invalid Telegram ID token.')
  let header, claims
  try {
    header = base64urlJson(parts[0])
    claims = base64urlJson(parts[1])
  } catch { throw new Error('Invalid Telegram ID token.') }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
    throw new Error('Unsupported Telegram token signature.')
  }
  const jwks = keys || await telegramKeys()
  const jwk = jwks.find(key => key.kid === header.kid && key.kty === 'RSA' && (!key.alg || key.alg === 'RS256'))
  if (!jwk) throw new Error('Telegram signing key not found.')
  let valid = false
  try {
    valid = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))
  } catch { throw new Error('Invalid Telegram token signature.') }
  if (!valid) throw new Error('Invalid Telegram token signature.')
  const seconds = Math.floor(now / 1000)
  if (claims.iss !== TELEGRAM_ISSUER || claims.aud !== String(clientId) ||
      typeof claims.sub !== 'string' || !claims.sub ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= seconds ||
      !Number.isSafeInteger(claims.iat) || claims.iat > seconds + 30 ||
      (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > seconds + 30)) ||
      claims.nonce !== nonce) {
    throw new Error('Invalid Telegram token claims.')
  }
  return {
    telegramId: telegramId(claims.id),
    username: typeof claims.preferred_username === 'string' ? claims.preferred_username.slice(0, 64) : null,
    name: typeof claims.name === 'string' ? claims.name.trim().slice(0, 80) || 'Telegram user' : 'Telegram user'
  }
}

async function exchangeTelegramCode(code, verifier, redirectUri, clientId, clientSecret) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code', code, redirect_uri: redirectUri,
    client_id: clientId, code_verifier: verifier
  })
  const response = await fetch(`${TELEGRAM_ISSUER}/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body,
    signal: AbortSignal.timeout(10000)
  })
  if (!response.ok) throw new Error('Telegram code exchange failed.')
  const tokens = await response.json()
  if (typeof tokens.id_token !== 'string') throw new Error('Telegram ID token missing.')
  return tokens.id_token
}

module.exports = { telegramId, verifyMiniAppData, verifyTelegramIdToken, exchangeTelegramCode }
