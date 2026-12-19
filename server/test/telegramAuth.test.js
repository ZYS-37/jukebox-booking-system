const crypto = require('crypto')
const { verifyMiniAppData, verifyTelegramIdToken } = require('../auth/telegram')
const { signFlow, readFlow } = require('../auth/session')

const now = Date.parse('2026-12-19T10:00:00Z')

function signedMiniAppData(fields, token = 'test:bot-secret') {
  const checkString = Object.entries(fields).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`).join('\n')
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = crypto.createHmac('sha256', secret).update(checkString).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}

test('Mini App identity requires a fresh Telegram signature', () => {
  const raw = signedMiniAppData({
    auth_date: String(Math.floor(now / 1000)),
    user: JSON.stringify({ id: 355977029, first_name: 'UAT', username: 'tester' })
  })
  expect(verifyMiniAppData(raw, 'test:bot-secret', now)).toEqual({
    telegramId: '355977029', username: 'tester', name: 'UAT'
  })
  expect(() => verifyMiniAppData(raw.replace('tester', 'intruder'), 'test:bot-secret', now)).toThrow()
  expect(() => verifyMiniAppData(raw, 'wrong-token', now)).toThrow()
  expect(() => verifyMiniAppData(raw, 'test:bot-secret', now + 301000)).toThrow()
  expect(() => verifyMiniAppData(`${raw}&auth_date=1`, 'test:bot-secret', now)).toThrow()
})

function signedIdToken(privateKey, claims) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const input = `${header}.${payload}`
  const signature = crypto.sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')
  return `${input}.${signature}`
}

test('OIDC token checks signature, issuer, audience, nonce, and expiry', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256' }
  const claims = {
    iss: 'https://oauth.telegram.org', aud: '12345', sub: 'telegram-subject', nonce: 'fresh-nonce',
    iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600,
    id: 355977029, name: 'UAT Admin', preferred_username: 'tester'
  }
  const token = signedIdToken(privateKey, claims)
  await expect(verifyTelegramIdToken(token, '12345', 'fresh-nonce', [jwk], now)).resolves.toMatchObject({ telegramId: '355977029' })
  await expect(verifyTelegramIdToken(token, 'wrong', 'fresh-nonce', [jwk], now)).rejects.toThrow()
  await expect(verifyTelegramIdToken(token, '12345', 'wrong-nonce', [jwk], now)).rejects.toThrow()
  await expect(verifyTelegramIdToken(token, '12345', 'fresh-nonce', [jwk], now + 3600000)).rejects.toThrow()
  const changed = signedIdToken(privateKey, { ...claims, id: 999 })
  const forged = `${changed.split('.').slice(0, 2).join('.')}.${token.split('.')[2]}`
  await expect(verifyTelegramIdToken(forged, '12345', 'fresh-nonce', [jwk], now)).rejects.toThrow()
})

test('OIDC flow cookie rejects tampering and expiry', () => {
  const flow = { state: 'state', nonce: 'nonce', verifier: 'verifier', createdAt: Date.now() }
  const cookie = signFlow(flow, 'session-secret')
  expect(readFlow({ headers: { cookie: `jb_oidc_flow=${cookie}` } }, 'session-secret')).toEqual(flow)
  expect(readFlow({ headers: { cookie: `jb_oidc_flow=${cookie}x` } }, 'session-secret')).toBeNull()
  expect(readFlow({ headers: { cookie: `jb_oidc_flow=${cookie}` } }, 'wrong-secret')).toBeNull()
  const expired = signFlow({ ...flow, createdAt: Date.now() - 6 * 60 * 1000 }, 'session-secret')
  expect(readFlow({ headers: { cookie: `jb_oidc_flow=${expired}` } }, 'session-secret')).toBeNull()
})
