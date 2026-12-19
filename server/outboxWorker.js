const { pool, withTransaction } = require('./db')
const { appendOutboxEvent } = require('./outbox')
const { telegramCall, escapeHtml, makeApprovalButtons } = require('./telegramApi')

async function claimEvent() {
  return withTransaction(async client => {
    const result = await client.query(
      `SELECT * FROM outbox_events
       WHERE status IN ('pending', 'failed', 'processing') AND next_attempt_at <= NOW()
         AND attempts < 8
       ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`
    )
    const event = result.rows[0]
    if (!event) return null
    await client.query(
      `UPDATE outbox_events SET status = 'processing', attempts = attempts + 1,
         next_attempt_at = NOW() + INTERVAL '2 minutes' WHERE id = $1`, [event.id]
    )
    return event
  })
}

async function fanOutRequest(event) {
  const requestId = event.payload.requestId
  await withTransaction(async client => {
    const request = await client.query(
      `SELECT r.status, u.telegram_user_id, u.telegram_username, u.display_name
       FROM approval_requests r JOIN users u ON u.id = r.user_id WHERE r.id = $1`, [requestId]
    )
    if (request.rows[0]?.status !== 'pending') return
    const admins = await client.query(
      `SELECT id, telegram_private_chat_id FROM users
       WHERE role = 'admin' AND status = 'approved' AND telegram_private_chat_id IS NOT NULL`
    )
    for (const admin of admins.rows) {
      await appendOutboxEvent(client, {
        type: 'telegram.approval_prompt', aggregateId: requestId,
        deduplicationKey: `approval-prompt:${requestId}:${admin.id}`,
        payload: { requestId: String(requestId), chatId: String(admin.telegram_private_chat_id) }
      })
    }
  })
}

async function fanOutDecision(event) {
  const requestId = event.payload.requestId
  await withTransaction(async client => {
    const applicant = await client.query(
      `SELECT u.telegram_private_chat_id FROM approval_requests r
       JOIN users u ON u.id = r.user_id WHERE r.id = $1`, [requestId]
    )
    if (applicant.rows[0]?.telegram_private_chat_id) {
      await appendOutboxEvent(client, {
        type: 'telegram.applicant_result', aggregateId: requestId,
        deduplicationKey: `applicant-result:${requestId}`,
        payload: { requestId: String(requestId), chatId: String(applicant.rows[0].telegram_private_chat_id),
          status: event.payload.status, certified: event.payload.certified }
      })
    }
    const prompts = await client.query(
      `SELECT id, payload FROM outbox_events WHERE event_type = 'telegram.approval_prompt'
       AND payload->>'requestId' = $1 AND status = 'delivered'`, [String(requestId)]
    )
    for (const prompt of prompts.rows) {
      if (!prompt.payload.messageId) continue
      await appendOutboxEvent(client, {
        type: 'telegram.approval_result', aggregateId: requestId,
        deduplicationKey: `approval-result:${requestId}:${prompt.id}`,
        payload: { requestId: String(requestId), chatId: prompt.payload.chatId,
          messageId: prompt.payload.messageId, status: event.payload.status }
      })
    }
  })
}

async function fanOutAccountStatus(event) {
  const { userId, status } = event.payload
  const result = await pool.query(
    `SELECT telegram_private_chat_id FROM users WHERE id = $1`, [userId]
  )
  const chatId = result.rows[0]?.telegram_private_chat_id
  if (!chatId) return
  await withTransaction(client => appendOutboxEvent(client, {
    type: 'telegram.account_status', aggregateId: userId,
    deduplicationKey: `account-status-message:${event.id}`,
    payload: { userId, status, chatId: String(chatId) }
  }))
}

async function deliver(event) {
  const p = event.payload
  if (event.event_type === 'user.approval_requested') return fanOutRequest(event)
  if (event.event_type === 'user.approval_decided') return fanOutDecision(event)
  if (event.event_type === 'user.account_status_changed') return fanOutAccountStatus(event)
  if (event.event_type === 'telegram.approval_prompt') {
    const result = await pool.query(
      `SELECT r.status, u.telegram_user_id, u.telegram_username, u.display_name
       FROM approval_requests r JOIN users u ON u.id = r.user_id WHERE r.id = $1`, [p.requestId]
    )
    const user = result.rows[0]
    if (user?.status !== 'pending') return
    const message = await telegramCall('sendMessage', {
      chat_id: p.chatId, parse_mode: 'HTML',
      text: `<b>Resident approval request</b>\n${escapeHtml(user.display_name)}\nHandle: ${user.telegram_username ? '@' + escapeHtml(user.telegram_username) : '(none)'}\nTelegram ID: <code>${escapeHtml(user.telegram_user_id)}</code>\nCheck the handle against the trusted roster before approving.`,
      reply_markup: await makeApprovalButtons(p.requestId)
    })
    await pool.query(
      `UPDATE outbox_events SET payload = payload || $2::jsonb WHERE id = $1`,
      [event.id, JSON.stringify({ messageId: message.message_id })]
    )
    return
  }
  if (event.event_type === 'telegram.approval_result') {
    try {
      await telegramCall('editMessageText', {
        chat_id: p.chatId, message_id: p.messageId,
        text: `Approval request #${p.requestId}: ${p.status}.`,
        reply_markup: { inline_keyboard: [] }
      })
    } catch (error) {
      if (!error.message.includes('message is not modified')) throw error
    }
    return
  }
  if (event.event_type === 'telegram.applicant_result') {
    await telegramCall('sendMessage', {
      chat_id: p.chatId,
      text: p.status === 'approved'
        ? `Your Jukebox account is approved${p.certified ? ' and MR-certified' : ''}. Open the app to continue.`
        : 'Your Jukebox account request was declined. Contact an admin if you need help.'
    })
    return
  }
  if (event.event_type === 'telegram.account_status') {
    await telegramCall('sendMessage', {
      chat_id: p.chatId,
      text: p.status === 'suspended'
        ? 'Your Jukebox account has been suspended. Contact an admin if you need help.'
        : 'Your Jukebox account has been restored. Log in to continue.'
    })
    return
  }
  throw new Error(`Unknown outbox event type: ${event.event_type}`)
}

async function dispatchOutbox({ limit = 8 } = {}) {
  if (process.env.OUTBOX_WORKER_ENABLED !== 'true') return 0
  let processed = 0
  for (let i = 0; i < limit; i++) {
    const event = await claimEvent()
    if (!event) break
    try {
      await deliver(event)
      await pool.query(
        `UPDATE outbox_events SET status = 'delivered', delivered_at = NOW(), last_error = NULL
         WHERE id = $1 AND status = 'processing'`, [event.id]
      )
    } catch (error) {
      console.error('Outbox delivery failed:', event.id, event.event_type, error.message)
      await pool.query(
        `UPDATE outbox_events SET status = CASE WHEN attempts >= 8 THEN 'dead' ELSE 'failed' END,
         last_error = LEFT($2, 500), next_attempt_at = NOW() + (LEAST(3600, POWER(2, attempts)::int * 30) * INTERVAL '1 second')
         WHERE id = $1`, [event.id, error.message]
      )
    }
    processed++
  }
  return processed
}

module.exports = { dispatchOutbox }
