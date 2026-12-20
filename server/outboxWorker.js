const { pool, withTransaction } = require('./db')
const { appendOutboxEvent } = require('./outbox')
const { telegramCall, escapeHtml, makeApprovalButtons, makeBookingRequestButtons } = require('./telegramApi')
const calendarSync = require('./calendar/sync')

async function claimEvent() {
  return withTransaction(async client => {
    const result = await client.query(
      `SELECT * FROM outbox_events
       WHERE status IN ('pending', 'failed', 'processing') AND next_attempt_at <= NOW()
         AND (event_type NOT LIKE 'calendar.%' OR $1::boolean)
         AND attempts < 8
       ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`
    , [calendarSync.configured()])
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
          status: event.payload.status }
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

async function fanOutBandBooking(event) {
  const bookingId = event.payload.bookingId
  const result = await pool.query(
    `SELECT b.name, u.telegram_private_chat_id,
            bk.slot_date::text AS slot_date, left(bk.slot_time::text, 5) AS slot_time
     FROM bookings bk JOIN bands b ON b.id = bk.band_id
     JOIN users u ON u.id = b.leader_user_id
     WHERE bk.id = $1 AND bk.status = 'confirmed'`, [bookingId]
  )
  const booking = result.rows[0]
  if (!booking?.telegram_private_chat_id) return
  await withTransaction(client => appendOutboxEvent(client, {
    type: 'telegram.band_booking', aggregateId: bookingId,
    deduplicationKey: `band-booking-message:${bookingId}`,
    payload: { chatId: String(booking.telegram_private_chat_id), bandName: booking.name,
      slotDate: booking.slot_date, slotTime: booking.slot_time }
  }))
}

async function fanOutBookingRequestPrompt(event) {
  const admins = await pool.query(`SELECT id, telegram_private_chat_id FROM users
    WHERE role = 'admin' AND status = 'approved' AND telegram_private_chat_id IS NOT NULL`)
  await withTransaction(async client => {
    for (const admin of admins.rows) await appendOutboxEvent(client, {
      type: 'telegram.booking_request_prompt', aggregateId: event.payload.requestId,
      deduplicationKey: `booking-request-prompt:${event.payload.requestId}:${admin.id}`,
      payload: { requestId: event.payload.requestId, chatId: String(admin.telegram_private_chat_id) }
    })
  })
}
async function fanOutBookingRequestStatus(event) {
  const result = await pool.query(`SELECT u.telegram_private_chat_id FROM booking_requests r
    JOIN users u ON u.id = r.requester_user_id WHERE r.id = $1`, [event.payload.requestId])
  const chatId = result.rows[0]?.telegram_private_chat_id
  if (!chatId) return
  await withTransaction(client => appendOutboxEvent(client, {
    type: 'telegram.booking_request_status', aggregateId: event.payload.requestId,
    deduplicationKey: `booking-request-status-message:${event.payload.requestId}:${event.payload.status}`,
    payload: { ...event.payload, chatId: String(chatId) }
  }))
}
async function fanOutIndividualBooking(event) {
  const result = await pool.query(`SELECT u.telegram_private_chat_id FROM bookings bk
    LEFT JOIN bands b ON b.id = bk.band_id
    JOIN users u ON u.id = COALESCE(bk.user_id, b.leader_user_id)
    WHERE bk.id = $1`, [event.payload.bookingId])
  const chatId = result.rows[0]?.telegram_private_chat_id
  if (!chatId) return
  await withTransaction(client => appendOutboxEvent(client, {
    type: 'telegram.individual_booking_cancelled', aggregateId: event.payload.bookingId,
    deduplicationKey: `individual-booking-cancelled:${event.payload.bookingId}`,
    payload: { ...event.payload, chatId: String(chatId) }
  }))
}

async function fanOutWeekHandoff(event) {
  const recipients = await pool.query(
    `SELECT id, telegram_private_chat_id FROM users
     WHERE status = 'approved' AND telegram_private_chat_id IS NOT NULL`
  )
  await withTransaction(async client => {
    for (const user of recipients.rows) {
      await appendOutboxEvent(client, {
        type: 'telegram.week_handoff', aggregateId: event.payload.week,
        deduplicationKey: `week-handoff-message:${event.payload.week}:${user.id}`,
        payload: { chatId: String(user.telegram_private_chat_id),
          week: event.payload.week, nextWeek: event.payload.nextWeek }
      })
    }
  })
}

async function fanOutBandRelease(event) {
  const result = await pool.query(
    `SELECT b.name, u.telegram_private_chat_id,
            bk.slot_date::text AS slot_date, left(bk.slot_time::text, 5) AS slot_time
     FROM bookings bk JOIN bands b ON b.id = bk.band_id
     JOIN users u ON u.id = b.leader_user_id
     WHERE bk.id = $1 AND bk.status = 'released'`, [event.payload.bookingId]
  )
  const booking = result.rows[0]
  if (!booking?.telegram_private_chat_id) return
  await withTransaction(client => appendOutboxEvent(client, {
    type: 'telegram.band_booking_released', aggregateId: event.payload.bookingId,
    deduplicationKey: `band-release-message:${event.payload.bookingId}`,
    payload: { chatId: String(booking.telegram_private_chat_id), bandName: booking.name,
      slotDate: booking.slot_date, slotTime: booking.slot_time }
  }))
}

async function deliver(event) {
  const p = event.payload
  if (event.event_type === 'calendar.booking_sync') return calendarSync.syncBooking(p.bookingId)
  if (event.event_type === 'calendar.block_sync') return calendarSync.syncBlock(p.blockId)
  if (['week.bidding_opened', 'week.bidding_closed', 'week.holiday_released',
    'week.holiday_closed', 'band.bids_saved', 'slot.availability_changed',
    'slot.blocked', 'slot.unblocked', 'user.admin_role_changed'].includes(event.event_type)) return
  if (event.event_type === 'user.approval_requested') return fanOutRequest(event)
  if (event.event_type === 'user.approval_decided') return fanOutDecision(event)
  if (event.event_type === 'user.account_status_changed') return fanOutAccountStatus(event)
  if (event.event_type === 'booking_request.admin_prompt') return fanOutBookingRequestPrompt(event)
  if (event.event_type === 'booking_request.status') return fanOutBookingRequestStatus(event)
  if (event.event_type === 'booking.confirmed') {
    const type = await pool.query('SELECT booking_type FROM bookings WHERE id = $1', [p.bookingId])
    if (type.rows[0]?.booking_type === 'band') return fanOutBandBooking(event)
    return
  }
  if (event.event_type === 'booking.cancelled') return fanOutIndividualBooking(event)
  if (event.event_type === 'week.handoff') return fanOutWeekHandoff(event)
  if (event.event_type === 'booking.released') return fanOutBandRelease(event)
  if (event.event_type === 'telegram.booking_request_prompt') {
    const result = await pool.query(`SELECT r.status, r.booking_type,
      r.slot_date::text AS slot_date, left(r.slot_time::text, 5) AS slot_time,
      u.display_name, b.name AS band_name FROM booking_requests r
      JOIN users u ON u.id = r.requester_user_id
      LEFT JOIN bands b ON b.id = r.band_id WHERE r.id = $1`, [p.requestId])
    const request = result.rows[0]
    if (request?.status !== 'pending') return
    await telegramCall('sendMessage', {
      chat_id: p.chatId,
      text: `${request.booking_type === 'band' ? 'Holiday band' : 'Individual'} slot request #${p.requestId}\n${request.display_name}${request.band_name ? ` for ${request.band_name}` : ''}\n${request.slot_date} ${request.slot_time} Singapore time.`,
      reply_markup: await makeBookingRequestButtons(p.requestId)
    })
    return
  }
  if (event.event_type === 'telegram.booking_request_status') {
    await telegramCall('sendMessage', { chat_id: p.chatId,
      text: `Your request for ${p.slotDate} at ${p.slotTime} is ${p.status}.` })
    return
  }
  if (event.event_type === 'telegram.booking_reminder') {
    const state = await pool.query('SELECT status FROM bookings WHERE id = $1', [p.bookingId])
    if (state.rows[0]?.status !== 'confirmed') return
    await telegramCall('sendMessage', { chat_id: p.chatId,
      text: `Reminder: ${p.bandName || 'your booking'} has a practice room slot on ${p.slotDate} at ${p.slotTime} (Singapore time).` })
    return
  }
  if (event.event_type === 'telegram.individual_booking_cancelled') {
    await telegramCall('sendMessage', { chat_id: p.chatId,
      text: `Your booking for ${p.slotDate} at ${p.slotTime} was ${p.status}.` })
    return
  }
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
        ? 'Your Jukebox account is approved. Open the app to continue.'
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
  if (event.event_type === 'telegram.band_booking') {
    await telegramCall('sendMessage', {
      chat_id: p.chatId,
      text: `${p.bandName} has a confirmed practice slot on ${p.slotDate} at ${p.slotTime} (Singapore time). No leader confirmation is needed.`
    })
    return
  }
  if (event.event_type === 'telegram.week_handoff') {
    await telegramCall('sendMessage', {
      chat_id: p.chatId,
      text: `Band allocation for the week of ${p.week} is finalized. Band bidding for the week of ${p.nextWeek} is open. Check the app for confirmed slots.`
    })
    return
  }
  if (event.event_type === 'telegram.band_booking_released') {
    await telegramCall('sendMessage', {
      chat_id: p.chatId,
      text: `${p.bandName} released the practice slot on ${p.slotDate} at ${p.slotTime} (Singapore time). The slot is no longer held by the band.`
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
