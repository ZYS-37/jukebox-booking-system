const express = require('express')
const crypto = require('crypto')
const { pool } = require('./db')
const { findOrCreateUser } = require('./auth/session')
const { decideApproval, ApprovalError } = require('./approval/service')
const { dispatchOutbox } = require('./outboxWorker')
const { telegramCall, tokenHash } = require('./telegramApi')
const { decide, BookingError } = require('./booking/service')

const router = express.Router()
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next)

function safeEqual(a, b) {
  if (!a || !b) return false
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

router.post('/webhook', asyncRoute(async (req, res) => {
  if (!safeEqual(req.get('X-Telegram-Bot-Api-Secret-Token'), process.env.TELEGRAM_WEBHOOK_SECRET)) {
    return res.status(403).json({ error: 'Invalid webhook secret.' })
  }
  const update = req.body || {}
  if (update.message?.text?.startsWith('/start') && update.message.chat?.type === 'private') {
    const from = update.message.from
    if (from?.id && String(from.id) === String(update.message.chat.id)) {
      const user = await findOrCreateUser({
        telegramId: String(from.id), username: from.username || null,
        name: [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Telegram user'
      })
      await pool.query('UPDATE users SET telegram_private_chat_id = $1 WHERE id = $2', [String(update.message.chat.id), user.id])
      await telegramCall('sendMessage', {
        chat_id: update.message.chat.id,
        text: `Your Telegram account is linked to this chat for Jukebox notifications. Open ${process.env.PUBLIC_APP_URL || 'the Jukebox app'} to continue.`
      })
    }
    return res.json({ ok: true })
  }

  const callback = update.callback_query
  if (!callback) return res.json({ ok: true })
  const bookingMatch = /^b:([1-9]\d*):([A-Za-z0-9_-]{32})$/.exec(callback.data || '')
  if (bookingMatch) {
    let message
    let decision
    try {
      const admin = await pool.query(
        "SELECT id FROM users WHERE telegram_user_id = $1 AND role = 'admin' AND status = 'approved'",
        [String(callback.from.id)])
      if (!admin.rows[0]) throw new BookingError('Approved admin access required.', 403)
      const token = await pool.query('SELECT action_type FROM bot_action_tokens WHERE token_hash = $1',
        [tokenHash(bookingMatch[2])])
      const action = token.rows[0]?.action_type?.replace(/^booking_/, '')
      if (!['approve', 'reject'].includes(action)) throw new BookingError('Decision button expired.', 409)
      decision = await decide({ requestId: bookingMatch[1], actorId: admin.rows[0].id,
        action, reason: action === 'reject' ? 'Rejected by admin in Telegram' : null,
        botTokenHash: tokenHash(bookingMatch[2]) })
      message = decision.alreadyDecided ? `Already ${decision.status}.` : `Request ${decision.status}.`
    } catch (error) {
      if (!(error instanceof BookingError)) throw error
      message = error.message
    }
    await telegramCall('answerCallbackQuery', {
      callback_query_id: callback.id, text: message.slice(0, 180), show_alert: !decision })
    if (decision && callback.message?.chat?.id && callback.message?.message_id) {
      await telegramCall('editMessageText', {
        chat_id: callback.message.chat.id, message_id: callback.message.message_id,
        text: `Individual request #${bookingMatch[1]}: ${decision.status}.`,
        reply_markup: { inline_keyboard: [] }
      }).catch(error => console.error('Booking request message edit failed:', error.message))
    }
    if (decision && !decision.alreadyDecided) await dispatchOutbox({ limit: 8 })
    return res.json({ ok: true })
  }
  const match = /^a:([1-9]\d*):([A-Za-z0-9_-]{32})$/.exec(callback.data || '')
  if (!match) {
    await telegramCall('answerCallbackQuery', { callback_query_id: callback.id, text: 'Unknown action.' })
    return res.json({ ok: true })
  }
  let message = 'Approval action completed.'
  let result
  try {
    const actor = await pool.query(
      `SELECT id FROM users WHERE telegram_user_id = $1 AND role = 'admin' AND status = 'approved'`,
      [String(callback.from.id)]
    )
    if (!actor.rows[0]) throw new ApprovalError('Approved admin access required.', 403)
    const token = await pool.query(
      `SELECT action_type FROM bot_action_tokens WHERE token_hash = $1`, [tokenHash(match[2])]
    )
    if (!token.rows[0]) throw new ApprovalError('This approval button has expired.', 409)
    result = await decideApproval({
      requestId: match[1], actorUserId: actor.rows[0].id, action: token.rows[0].action_type,
      source: 'telegram', rosterConfirmed: true, botTokenHash: tokenHash(match[2])
    })
    message = result.alreadyDecided ? `Already ${result.status}.` : `Account ${result.status}.`
  } catch (error) {
    if (!(error instanceof ApprovalError)) throw error
    message = error.message
  }
  await telegramCall('answerCallbackQuery', { callback_query_id: callback.id, text: message.slice(0, 180), show_alert: !result })
  if (result && callback.message?.chat?.id && callback.message?.message_id) {
    await telegramCall('editMessageText', {
      chat_id: callback.message.chat.id, message_id: callback.message.message_id,
      text: `Approval request #${match[1]}: ${result.status}.`,
      reply_markup: { inline_keyboard: [] }
    }).catch(error => console.error('Approval message edit failed:', error.message))
  }
  if (result && !result.alreadyDecided) await dispatchOutbox({ limit: 8 })
  res.json({ ok: true })
}))

module.exports = router
