const crypto = require('crypto')
const { pool } = require('./db')

async function telegramCall(method, body) {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not configured.')
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000)
  })
  const result = await response.json()
  if (!response.ok || !result.ok) throw new Error(`Telegram ${method}: ${result.description || response.status}`)
  return result.result
}

function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function tokenHash(token) { return crypto.createHash('sha256').update(token).digest('hex') }

async function makeApprovalButtons(requestId) {
  const actions = [
    ['approve_certify', 'Approve + certify'], ['approve', 'Approve'], ['reject', 'Reject']
  ]
  const buttons = []
  for (const [action, label] of actions) {
    const token = crypto.randomBytes(24).toString('base64url')
    await pool.query(
      `INSERT INTO bot_action_tokens (token_hash, action_type, subject_id, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '7 days')`,
      [tokenHash(token), action, requestId]
    )
    buttons.push({ text: label, callback_data: `a:${requestId}:${token}` })
  }
  const url = process.env.PUBLIC_APP_URL
  return { inline_keyboard: [buttons, ...(url ? [[{ text: 'Open web app', url }]] : [])] }
}

async function makeBookingRequestButtons(requestId) {
  const buttons = []
  for (const [action, label] of [['approve', 'Approve slot'], ['reject', 'Reject']]) {
    const token = crypto.randomBytes(24).toString('base64url')
    await pool.query(
      `INSERT INTO bot_action_tokens (token_hash, action_type, subject_id, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '7 days')`,
      [tokenHash(token), `booking_${action}`, requestId])
    buttons.push({ text: label, callback_data: `b:${requestId}:${token}` })
  }
  return { inline_keyboard: [buttons] }
}

module.exports = { telegramCall, escapeHtml, tokenHash, makeApprovalButtons, makeBookingRequestButtons }
