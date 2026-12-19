const { withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')
const { BiddingError } = require('./service')

async function releaseBandBooking({ bookingId, actorId, reason = null }) {
  if (!/^[1-9]\d*$/.test(String(bookingId))) throw new BiddingError('Invalid booking ID.')
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) || null : null
  return withTransaction(async client => {
    const result = await client.query(
      `SELECT bk.id, bk.band_id, bk.booking_type, bk.status,
              bk.slot_date::text AS slot_date, left(bk.slot_time::text, 5) AS slot_time,
              b.leader_user_id
       FROM bookings bk JOIN bands b ON b.id = bk.band_id
       WHERE bk.id = $1 FOR UPDATE OF bk`, [bookingId]
    )
    const booking = result.rows[0]
    if (!booking || booking.booking_type !== 'band') throw new BiddingError('Band booking not found.', 404)
    if (String(booking.leader_user_id) !== String(actorId)) {
      throw new BiddingError('Only the current band leader may release this slot.', 403)
    }
    if (booking.status === 'released') return { bookingId: String(booking.id), status: 'released', alreadyReleased: true }
    if (booking.status !== 'confirmed') throw new BiddingError('This booking cannot be released.', 409)
    const start = new Date(`${booking.slot_date}T${booking.slot_time}:00+08:00`)
    if (Date.now() >= start.getTime()) throw new BiddingError('A started slot cannot be released.', 409)
    await client.query(
      `UPDATE bookings SET status = 'released', released_at = NOW(), change_reason = $2
       WHERE id = $1`, [booking.id, cleanReason]
    )
    await client.query(
      `INSERT INTO booking_events (booking_id, actor_user_id, event_type, reason)
       VALUES ($1, $2, 'released', $3)`, [booking.id, actorId, cleanReason]
    )
    await appendOutboxEvent(client, {
      type: 'booking.released', aggregateId: booking.id,
      deduplicationKey: `booking-released:${booking.id}`,
      payload: { bookingId: String(booking.id), actorUserId: actorId,
        slotDate: booking.slot_date, slotTime: booking.slot_time }
    })
    await appendOutboxEvent(client, {
      type: 'slot.availability_changed', aggregateId: `${booking.slot_date}:${booking.slot_time}`,
      deduplicationKey: `slot-released:${booking.id}`,
      payload: { bookingId: String(booking.id), slotDate: booking.slot_date, slotTime: booking.slot_time }
    })
    return { bookingId: String(booking.id), status: 'released', alreadyReleased: false }
  })
}

module.exports = { releaseBandBooking }
