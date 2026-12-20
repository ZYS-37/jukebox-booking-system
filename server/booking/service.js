const { pool, withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')
const { SLOT_TIMES, mondayOf, isMonday } = require('../bidding/dates')
const { lockSlot } = require('./slotLock')
const { bookingSync } = require('../calendar/outbox')

class BookingError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}
const validId = value => /^[1-9]\d*$/.test(String(value))
const start = (date, time) => Date.parse(`${date}T${time}:00+08:00`)
const weekOpen = row => row && ((row.mode === 'normal' && row.phase === 'individual_open') ||
  (row.mode === 'holiday' && row.phase === 'holiday_released'))
async function requireUnblocked(client, date, time) {
  const blocked = await client.query(`SELECT id FROM slot_blocks
    WHERE slot_date = $1 AND slot_time = $2 AND removed_at IS NULL`, [date, time])
  if (blocked.rows[0]) throw new BookingError('This slot is blocked for an event.', 409)
}
async function openWeek(client, date, { decision = false } = {}) {
  const state = await client.query(
    'SELECT mode, phase, released_at FROM booking_weeks WHERE target_week_monday = $1 FOR UPDATE',
    [mondayOf(date)])
  const week = state.rows[0]
  if (!weekOpen(week) && !(decision && week?.mode === 'holiday' &&
      week.phase === 'closed' && week.released_at)) {
    throw new BookingError('Requests are closed for this week.', 409)
  }
  return week
}
async function actor(client, id, { admin = false } = {}) {
  const result = await client.query('SELECT id, role, status FROM users WHERE id = $1', [id])
  const user = result.rows[0]
  if (!user || user.status !== 'approved' || (admin && user.role !== 'admin')) {
    throw new BookingError(admin ? 'Approved admin access required.' : 'Approved account required.', 403)
  }
  return user
}
function validateSlot(date, time) {
  if (!mondayOf(date) || !SLOT_TIMES.includes(time)) throw new BookingError('Choose a valid Singapore practice slot.')
}
async function event(client, id, status, date, time) {
  await appendOutboxEvent(client, {
    type: 'booking_request.status', aggregateId: id,
    deduplicationKey: `booking-request:${id}:${status}`,
    payload: { requestId: String(id), status, slotDate: date, slotTime: time }
  })
}
async function submitIndividual({ actorId, slotDate, slotTime }) {
  validateSlot(slotDate, slotTime)
  return withTransaction(async client => {
    await lockSlot(client, slotDate, slotTime)
    await actor(client, actorId)
    await openWeek(client, slotDate)
    await requireUnblocked(client, slotDate, slotTime)
    if (start(slotDate, slotTime) - Date.now() < 72 * 3600000) throw new BookingError('Submit at least 72 hours before the slot.', 409)
    const occupied = await client.query("SELECT id FROM bookings WHERE slot_date = $1 AND slot_time = $2 AND status = 'confirmed'", [slotDate, slotTime])
    if (occupied.rows[0]) throw new BookingError('This slot is already booked.', 409)
    const duplicate = await client.query("SELECT id FROM booking_requests WHERE booking_type = 'individual' AND requester_user_id = $1 AND slot_date = $2 AND slot_time = $3 AND status = 'pending'", [actorId, slotDate, slotTime])
    if (duplicate.rows[0]) throw new BookingError('You already have a pending request for this slot.', 409)
    const result = await client.query("INSERT INTO booking_requests (booking_type, requester_user_id, slot_date, slot_time) VALUES ('individual', $1, $2, $3) RETURNING id", [actorId, slotDate, slotTime])
    const id = result.rows[0].id
    await event(client, id, 'pending', slotDate, slotTime)
    await appendOutboxEvent(client, { type: 'booking_request.admin_prompt', aggregateId: id,
      deduplicationKey: `booking-request-admin:${id}`, payload: { requestId: String(id) } })
    return { requestId: String(id), status: 'pending' }
  })
}
async function submitHolidayBand({ actorId, bandId, slotDate, slotTime }) {
  validateSlot(slotDate, slotTime)
  if (!validId(bandId)) throw new BookingError('Choose a valid band.')
  return withTransaction(async client => {
    await lockSlot(client, slotDate, slotTime)
    await actor(client, actorId)
    const week = await openWeek(client, slotDate)
    if (week.mode !== 'holiday' || week.phase !== 'holiday_released') {
      throw new BookingError('Band holiday requests are closed for this week.', 409)
    }
    await requireUnblocked(client, slotDate, slotTime)
    if (start(slotDate, slotTime) <= Date.now()) throw new BookingError('This slot has started.', 409)
    const band = await client.query(`SELECT b.id FROM bands b
      WHERE b.id = $1 AND b.leader_user_id = $2 AND b.is_active = TRUE FOR UPDATE`,
      [bandId, actorId])
    if (!band.rows[0]) throw new BookingError('Only the active band leader may request this slot.', 403)
    const occupied = await client.query(
      "SELECT id FROM bookings WHERE slot_date = $1 AND slot_time = $2 AND status = 'confirmed'",
      [slotDate, slotTime])
    if (occupied.rows[0]) throw new BookingError('This slot is already booked.', 409)
    const duplicate = await client.query(`SELECT id FROM booking_requests
      WHERE booking_type = 'band' AND band_id = $1 AND slot_date = $2 AND slot_time = $3
        AND status = 'pending'`, [bandId, slotDate, slotTime])
    if (duplicate.rows[0]) throw new BookingError('This band already has a pending request for this slot.', 409)
    const result = await client.query(`INSERT INTO booking_requests
      (booking_type, requester_user_id, band_id, slot_date, slot_time)
      VALUES ('band', $1, $2, $3, $4) RETURNING id`,
      [actorId, bandId, slotDate, slotTime])
    const id = result.rows[0].id
    await event(client, id, 'pending', slotDate, slotTime)
    await appendOutboxEvent(client, { type: 'booking_request.admin_prompt', aggregateId: id,
      deduplicationKey: `booking-request-admin:${id}`, payload: { requestId: String(id) } })
    return { requestId: String(id), status: 'pending' }
  })
}
async function listMine(actorId, week) {
  if (!isMonday(week)) throw new BookingError('Choose a valid Monday.')
  const result = await pool.query(`SELECT r.id, r.booking_type, r.band_id, b.name AS band_name,
    r.slot_date::text AS slot_date, left(r.slot_time::text, 5) AS slot_time,
    r.status, r.booking_id, bk.status AS booking_status,
    r.decision_reason, r.created_at, r.decided_at
    FROM booking_requests r LEFT JOIN bands b ON b.id = r.band_id
    LEFT JOIN bookings bk ON bk.id = r.booking_id
    WHERE r.requester_user_id = $1 AND r.slot_date BETWEEN $2::date AND $2::date + 6
    ORDER BY r.slot_date, r.slot_time, r.created_at DESC`, [actorId, week])
  return result.rows
}
async function listPending(week) {
  if (week && !isMonday(week)) throw new BookingError('Choose a valid Monday.')
  const result = await pool.query(`SELECT r.id, r.booking_type, b.name AS band_name,
    r.slot_date::text AS slot_date, left(r.slot_time::text, 5) AS slot_time,
    r.requester_user_id, u.display_name, u.telegram_username, u.telegram_user_id, r.created_at
    FROM booking_requests r JOIN users u ON u.id = r.requester_user_id
    LEFT JOIN bands b ON b.id = r.band_id
    WHERE r.status = 'pending'
    AND (r.slot_date + r.slot_time) AT TIME ZONE 'Asia/Singapore' > NOW()
    AND ($1::date IS NULL OR r.slot_date BETWEEN $1::date AND $1::date + 6)
    ORDER BY r.slot_date, r.slot_time, r.created_at, r.id`, [week || null])
  return result.rows
}
async function requestSlot(client, id) {
  const result = await client.query("SELECT slot_date::text AS date, left(slot_time::text, 5) AS time FROM booking_requests WHERE id = $1", [id])
  if (!result.rows[0]) throw new BookingError('Request not found.', 404)
  return result.rows[0]
}
async function withdraw({ requestId, actorId }) {
  if (!validId(requestId)) throw new BookingError('Invalid request ID.')
  return withTransaction(async client => {
    const { date, time } = await requestSlot(client, requestId)
    await lockSlot(client, date, time)
    const r = (await client.query('SELECT * FROM booking_requests WHERE id = $1 FOR UPDATE', [requestId])).rows[0]
    if (String(r.requester_user_id) !== String(actorId)) throw new BookingError('This is not your request.', 403)
    if (r.status === 'withdrawn') return { requestId: String(requestId), status: r.status, alreadyDecided: true }
    if (r.status !== 'pending') throw new BookingError(`Request is already ${r.status}.`, 409)
    await client.query("UPDATE booking_requests SET status = 'withdrawn', decided_at = NOW() WHERE id = $1", [requestId])
    await event(client, requestId, 'withdrawn', date, time)
    return { requestId: String(requestId), status: 'withdrawn' }
  })
}
async function decide({ requestId, actorId, action, reason, botTokenHash = null }) {
  if (!validId(requestId) || !['approve', 'reject'].includes(action)) throw new BookingError('Invalid decision.')
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : ''
  if (action === 'reject' && !botTokenHash && cleanReason.length < 3) throw new BookingError('Give a rejection reason of at least three characters.')
  return withTransaction(async client => {
    const { date, time } = await requestSlot(client, requestId)
    await lockSlot(client, date, time)
    await actor(client, actorId, { admin: true })
    const r = (await client.query('SELECT * FROM booking_requests WHERE id = $1 FOR UPDATE', [requestId])).rows[0]
    if (!['individual', 'band'].includes(r.booking_type)) throw new BookingError('Request not found.', 404)
    if (r.status !== 'pending') return { requestId: String(requestId), status: r.status, bookingId: r.booking_id && String(r.booking_id), alreadyDecided: true }
    if (botTokenHash) {
      const token = await client.query(`SELECT id FROM bot_action_tokens WHERE token_hash = $1 AND subject_id = $2
        AND action_type = $3 AND expires_at > NOW() AND consumed_at IS NULL FOR UPDATE`,
        [botTokenHash, requestId, `booking_${action}`])
      if (!token.rows[0]) throw new BookingError('This decision button has expired.', 409)
      await client.query('UPDATE bot_action_tokens SET consumed_at = NOW() WHERE id = $1', [token.rows[0].id])
    }
    if (start(date, time) <= Date.now()) throw new BookingError('This slot has started.', 409)
    const week = await openWeek(client, date, { decision: true })
    await requireUnblocked(client, date, time)
    if (action === 'reject') {
      await client.query("UPDATE booking_requests SET status = 'rejected', decided_by = $2, decision_reason = $3, decided_at = NOW() WHERE id = $1",
        [requestId, actorId, cleanReason || 'Rejected by admin'])
      await event(client, requestId, 'rejected', date, time)
      return { requestId: String(requestId), status: 'rejected' }
    }
    if (r.booking_type === 'band') {
      if (week.mode !== 'holiday') throw new BookingError('Band requests require a holiday week.', 409)
      const band = await client.query(`SELECT b.id FROM bands b JOIN users u ON u.id = b.leader_user_id
        WHERE b.id = $1 AND b.leader_user_id = $2 AND b.is_active = TRUE
          AND u.status = 'approved' FOR UPDATE OF b`, [r.band_id, r.requester_user_id])
      if (!band.rows[0]) throw new BookingError('The band or its leader is no longer eligible.', 409)
    }
    const occupied = await client.query("SELECT id FROM bookings WHERE slot_date = $1 AND slot_time = $2 AND status = 'confirmed'", [date, time])
    if (occupied.rows[0]) throw new BookingError('This slot is already booked.', 409)
    const booking = r.booking_type === 'band'
      ? await client.query(`INSERT INTO bookings (booking_type, band_id, slot_date, slot_time)
          VALUES ('band', $1, $2, $3) RETURNING id`, [r.band_id, date, time])
      : await client.query(`INSERT INTO bookings (booking_type, user_id, slot_date, slot_time)
          VALUES ('individual', $1, $2, $3) RETURNING id`, [r.requester_user_id, date, time])
    const bookingId = booking.rows[0].id
    await client.query("UPDATE booking_requests SET status = 'approved', decided_by = $2, decision_reason = $3, booking_id = $4, decided_at = NOW() WHERE id = $1",
      [requestId, actorId, cleanReason || null, bookingId])
    const losers = await client.query(`UPDATE booking_requests SET status = 'unavailable', decided_by = $3,
      decision_reason = 'Slot assigned to another requester', decided_at = NOW()
      WHERE slot_date = $1 AND slot_time = $2 AND status = 'pending' RETURNING id`, [date, time, actorId])
    await client.query("INSERT INTO booking_events (booking_id, actor_user_id, event_type, reason) VALUES ($1, $2, 'confirmed', $3)",
      [bookingId, actorId, cleanReason || null])
    await appendOutboxEvent(client, { type: 'booking.confirmed', aggregateId: bookingId,
      deduplicationKey: `booking-confirmed:${bookingId}`,
      payload: { bookingId: String(bookingId), slotDate: date, slotTime: time } })
    await bookingSync(client, bookingId, 'confirmed')
    await event(client, requestId, 'approved', date, time)
    for (const loser of losers.rows) await event(client, loser.id, 'unavailable', date, time)
    return { requestId: String(requestId), status: 'approved', bookingId: String(bookingId), unavailable: losers.rows.length }
  })
}
async function expirePending(limit = 40) {
  let count = 0
  for (let i = 0; i < limit; i++) {
    const row = await pool.query(`SELECT id, slot_date::text AS date, left(slot_time::text, 5) AS time
      FROM booking_requests WHERE status = 'pending'
      AND (slot_date + slot_time) AT TIME ZONE 'Asia/Singapore' <= NOW()
      ORDER BY slot_date, slot_time, id LIMIT 1`)
    if (!row.rows[0]) break
    const { id, date, time } = row.rows[0]
    const changed = await withTransaction(async client => {
      await lockSlot(client, date, time)
      const result = await client.query(`UPDATE booking_requests SET status = 'expired', decided_at = NOW()
        WHERE id = $1 AND status = 'pending'
        AND (slot_date + slot_time) AT TIME ZONE 'Asia/Singapore' <= NOW() RETURNING id`, [id])
      if (result.rows[0]) await event(client, id, 'expired', date, time)
      return Boolean(result.rows[0])
    })
    if (changed) count++
  }
  return count
}
async function changeBooking({ bookingId, actorId, action, reason }) {
  if (!validId(bookingId) || !['release', 'cancel'].includes(action)) throw new BookingError('Invalid booking action.')
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : ''
  return withTransaction(async client => {
    const slot = await client.query("SELECT slot_date::text AS date, left(slot_time::text, 5) AS time FROM bookings WHERE id = $1", [bookingId])
    if (!slot.rows[0]) throw new BookingError('Booking not found.', 404)
    const { date, time } = slot.rows[0]
    await lockSlot(client, date, time)
    const bk = (await client.query(`SELECT bk.*, b.leader_user_id FROM bookings bk LEFT JOIN bands b ON b.id = bk.band_id
      WHERE bk.id = $1 FOR UPDATE OF bk`, [bookingId])).rows[0]
    const user = await actor(client, actorId)
    if (action === 'release' && (bk.booking_type !== 'band' || String(bk.leader_user_id) !== String(actorId))) {
      throw new BookingError('Only the current band leader may release this slot.', 403)
    }
    if (action === 'cancel' && user.role !== 'admin' &&
        (bk.booking_type !== 'individual' || String(bk.user_id) !== String(actorId))) {
      throw new BookingError('Only the booking owner or an admin may cancel this slot.', 403)
    }
    if (user.role === 'admin' && action === 'cancel' && cleanReason.length < 3) throw new BookingError('Give an admin cancellation reason.')
    if (bk.status !== 'confirmed') return { bookingId: String(bookingId), status: bk.status,
      alreadyChanged: true, ...(action === 'release' ? { alreadyReleased: bk.status === 'released' } : {}) }
    const remaining = start(date, time) - Date.now()
    if (remaining <= 0) throw new BookingError('A started slot cannot be changed.', 409)
    const status = action === 'release' ? 'released' : remaining < 72 * 3600000 ? 'late_cancelled' : 'cancelled'
    await client.query(`UPDATE bookings SET status = $2, change_reason = $3,
      released_at = CASE WHEN $2 = 'released' THEN NOW() ELSE released_at END,
      cancelled_at = CASE WHEN $2 <> 'released' THEN NOW() ELSE cancelled_at END WHERE id = $1`,
      [bookingId, status, cleanReason || null])
    await client.query('INSERT INTO booking_events (booking_id, actor_user_id, event_type, reason) VALUES ($1, $2, $3, $4)',
      [bookingId, actorId, status, cleanReason || null])
    await appendOutboxEvent(client, { type: action === 'release' ? 'booking.released' : 'booking.cancelled',
      aggregateId: bookingId, deduplicationKey: `booking-${status}:${bookingId}`,
      payload: { bookingId: String(bookingId), actorUserId: actorId, slotDate: date, slotTime: time, status } })
    await bookingSync(client, bookingId, status)
    await appendOutboxEvent(client, { type: 'slot.availability_changed', aggregateId: `${date}:${time}`,
      deduplicationKey: `slot-freed:${bookingId}`,
      payload: { bookingId: String(bookingId), slotDate: date, slotTime: time } })
    return { bookingId: String(bookingId), status, alreadyChanged: false,
      ...(action === 'release' ? { alreadyReleased: false } : {}) }
  })
}
module.exports = { BookingError, submitIndividual, submitHolidayBand, listMine, listPending, withdraw, decide, expirePending, changeBooking }
