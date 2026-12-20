const { google } = require('googleapis')
const { pool } = require('../db')

function configured() {
  return process.env.ENABLE_GOOGLE_CALENDAR === 'true' &&
    Boolean(process.env.GOOGLE_CALENDAR_ID && process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL &&
      process.env.GOOGLE_PRIVATE_KEY)
}
function calendar() {
  const auth = new google.auth.JWT({
    email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/calendar.events']
  })
  return google.calendar({ version: 'v3', auth })
}
const eventId = (kind, id) => `mr${kind}${String(id).padStart(10, '0')}`
function eventTime(date, time) {
  const start = new Date(`${date}T${time}:00+08:00`)
  const end = new Date(start.getTime() + 2 * 3600000)
  return { start: { dateTime: start.toISOString(), timeZone: 'Asia/Singapore' },
    end: { dateTime: end.toISOString(), timeZone: 'Asia/Singapore' } }
}
function code(error) { return Number(error.code || error.response?.status) }
async function insertOnce(api, id, summary, date, time, description) {
  try {
    await api.events.insert({ calendarId: process.env.GOOGLE_CALENDAR_ID,
      requestBody: { id, summary, description, ...eventTime(date, time) } })
    return false
  } catch (error) {
    if (code(error) !== 409) throw error
    const existing = await api.events.get({ calendarId: process.env.GOOGLE_CALENDAR_ID, eventId: id })
    if (existing.data.status === 'cancelled') throw new Error('Calendar event ID is cancelled; operator review required.')
    return true
  }
}
async function deleteOnce(api, id) {
  try { await api.events.delete({ calendarId: process.env.GOOGLE_CALENDAR_ID, eventId: id }) }
  catch (error) { if (code(error) !== 404 && code(error) !== 410) throw error }
}
async function syncBooking(bookingId) {
  if (!configured()) throw new Error('Google Calendar is not configured.')
  const result = await pool.query(`SELECT bk.id, bk.status, bk.booking_type,
    bk.slot_date::text AS slot_date, left(bk.slot_time::text, 5) AS slot_time,
    b.name AS band_name, u.display_name AS user_name
    FROM bookings bk LEFT JOIN bands b ON b.id = bk.band_id
    LEFT JOIN users u ON u.id = bk.user_id WHERE bk.id = $1`, [bookingId])
  const booking = result.rows[0]
  if (!booking) throw new Error(`Booking ${bookingId} no longer exists.`)
  const id = eventId('booking', bookingId)
  const api = calendar()
  try {
    if (booking.status === 'confirmed') {
      const existed = await insertOnce(api, id, `Practice room: ${booking.band_name || booking.user_name}`,
        booking.slot_date, booking.slot_time, `Jukebox booking #${bookingId}`)
      if (existed) await api.events.patch({ calendarId: process.env.GOOGLE_CALENDAR_ID, eventId: id,
        requestBody: { summary: `Practice room: ${booking.band_name || booking.user_name}` } })
      await pool.query(`UPDATE bookings SET google_calendar_event_id = $2,
        calendar_sync_status = 'synced', calendar_sync_error = NULL WHERE id = $1`, [bookingId, id])
    } else {
      await deleteOnce(api, id)
      await pool.query(`UPDATE bookings SET google_calendar_event_id = NULL,
        calendar_sync_status = 'deleted', calendar_sync_error = NULL WHERE id = $1`, [bookingId])
    }
  } catch (error) {
    await pool.query(`UPDATE bookings SET calendar_sync_status = 'failed',
      calendar_sync_error = LEFT($2, 500) WHERE id = $1`, [bookingId, error.message])
    throw error
  }
}
async function syncBlock(blockId) {
  if (!configured()) throw new Error('Google Calendar is not configured.')
  const result = await pool.query(`SELECT id, slot_date::text AS slot_date,
    left(slot_time::text, 5) AS slot_time, label, removed_at FROM slot_blocks WHERE id = $1`, [blockId])
  const block = result.rows[0]
  if (!block) throw new Error(`Slot block ${blockId} no longer exists.`)
  const id = eventId('block', blockId)
  const api = calendar()
  if (block.removed_at) await deleteOnce(api, id)
  else await insertOnce(api, id, `Practice room blocked: ${block.label}`,
    block.slot_date, block.slot_time, `Jukebox event block #${blockId}`)
}
module.exports = { configured, eventId, eventTime, syncBooking, syncBlock }
