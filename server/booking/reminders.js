const { withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')

async function queueReminders(limit = 40) {
  return withTransaction(async client => {
    const due = await client.query(`SELECT bk.id, bk.slot_date::text AS slot_date,
      left(bk.slot_time::text, 5) AS slot_time, b.name AS band_name,
      u.telegram_private_chat_id
      FROM bookings bk LEFT JOIN bands b ON b.id = bk.band_id
      JOIN users u ON u.id = COALESCE(bk.user_id, b.leader_user_id)
      WHERE bk.status = 'confirmed' AND u.telegram_private_chat_id IS NOT NULL
        AND (bk.slot_date + bk.slot_time) AT TIME ZONE 'Asia/Singapore' > NOW()
        AND (bk.slot_date + bk.slot_time) AT TIME ZONE 'Asia/Singapore' <= NOW() + INTERVAL '24 hours'
      ORDER BY bk.slot_date, bk.slot_time LIMIT $1`, [limit])
    let queued = 0
    for (const booking of due.rows) {
      const id = await appendOutboxEvent(client, {
        type: 'telegram.booking_reminder', aggregateId: booking.id,
        deduplicationKey: `booking-reminder:${booking.id}`,
        payload: { bookingId: String(booking.id), chatId: String(booking.telegram_private_chat_id),
          bandName: booking.band_name, slotDate: booking.slot_date, slotTime: booking.slot_time }
      })
      if (id) queued++
    }
    return queued
  })
}
module.exports = { queueReminders }
