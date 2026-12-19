const { pool, withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')
const { SLOT_TIMES, mondayOf, isMonday } = require('../bidding/dates')
const { lockSlot } = require('./slotLock')
const { blockSync } = require('../calendar/outbox')

class BlockError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}
const validId = value => /^[1-9]\d*$/.test(String(value))
const startsAt = (date, time) => Date.parse(`${date}T${time}:00+08:00`)
async function requireAdmin(client, id) {
  const result = await client.query("SELECT id FROM users WHERE id = $1 AND role = 'admin' AND status = 'approved'", [id])
  if (!result.rows[0]) throw new BlockError('Approved admin access required.', 403)
}
function validate(date, times, label) {
  const clean = typeof label === 'string' ? label.trim().replace(/\s+/g, ' ') : ''
  if (!mondayOf(date) || !Array.isArray(times) || times.length < 1 || times.length > 8 ||
      new Set(times).size !== times.length || times.some(time => !SLOT_TIMES.includes(time)) ||
      clean.length < 2 || clean.length > 120) {
    throw new BlockError('Choose a valid date, distinct practice slots, and a 2–120 character event label.')
  }
  if (times.some(time => startsAt(date, time) <= Date.now())) {
    throw new BlockError('Only future slots can be blocked.', 409)
  }
  return { date, times: [...times].sort(), label: clean }
}
async function createBlocks({ actorId, slotDate, slotTimes, label }) {
  const input = validate(slotDate, slotTimes, label)
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const blocks = []
    for (const time of input.times) {
      await lockSlot(client, input.date, time)
      const occupied = await client.query("SELECT id FROM bookings WHERE slot_date = $1 AND slot_time = $2 AND status = 'confirmed'", [input.date, time])
      if (occupied.rows[0]) throw new BlockError(`${input.date} ${time} already has a confirmed booking.`, 409)
      const existing = await client.query('SELECT id FROM slot_blocks WHERE slot_date = $1 AND slot_time = $2 AND removed_at IS NULL', [input.date, time])
      if (existing.rows[0]) throw new BlockError(`${input.date} ${time} is already blocked.`, 409)
      const inserted = await client.query(`INSERT INTO slot_blocks (slot_date, slot_time, label, created_by)
        VALUES ($1, $2, $3, $4) RETURNING id`, [input.date, time, input.label, actorId])
      const id = inserted.rows[0].id
      const pending = await client.query(`UPDATE booking_requests
        SET status = 'unavailable', decided_by = $3,
          decision_reason = 'Slot blocked for an event', decided_at = NOW()
        WHERE slot_date = $1 AND slot_time = $2 AND status = 'pending' RETURNING id`,
      [input.date, time, actorId])
      for (const request of pending.rows) await appendOutboxEvent(client, {
        type: 'booking_request.status', aggregateId: request.id,
        deduplicationKey: `booking-request:${request.id}:unavailable`,
        payload: { requestId: String(request.id), status: 'unavailable',
          slotDate: input.date, slotTime: time }
      })
      await appendOutboxEvent(client, { type: 'slot.blocked', aggregateId: id,
        deduplicationKey: `slot-blocked:${id}`,
        payload: { blockId: String(id), slotDate: input.date, slotTime: time } })
      await blockSync(client, id, 'created')
      blocks.push({ id: String(id), slot_date: input.date, slot_time: time, label: input.label })
    }
    return { blocks }
  })
}
async function removeBlock({ actorId, blockId }) {
  if (!validId(blockId)) throw new BlockError('Invalid block ID.')
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const slot = await client.query(`SELECT slot_date::text AS date, left(slot_time::text, 5) AS time
      FROM slot_blocks WHERE id = $1`, [blockId])
    if (!slot.rows[0]) throw new BlockError('Block not found.', 404)
    const { date, time } = slot.rows[0]
    await lockSlot(client, date, time)
    const current = await client.query('SELECT removed_at FROM slot_blocks WHERE id = $1 FOR UPDATE', [blockId])
    if (current.rows[0].removed_at) return { blockId: String(blockId), status: 'removed', alreadyRemoved: true }
    await client.query('UPDATE slot_blocks SET removed_at = NOW(), removed_by = $2 WHERE id = $1', [blockId, actorId])
    await appendOutboxEvent(client, { type: 'slot.unblocked', aggregateId: blockId,
      deduplicationKey: `slot-unblocked:${blockId}`,
      payload: { blockId: String(blockId), slotDate: date, slotTime: time } })
    await blockSync(client, blockId, 'removed')
    return { blockId: String(blockId), status: 'removed', alreadyRemoved: false }
  })
}
async function listBlocks(week) {
  if (!isMonday(week)) throw new BlockError('Choose a valid Monday.')
  const result = await pool.query(`SELECT id, slot_date::text AS slot_date,
    left(slot_time::text, 5) AS slot_time, label, created_at
    FROM slot_blocks WHERE removed_at IS NULL
      AND slot_date BETWEEN $1::date AND $1::date + 6 ORDER BY slot_date, slot_time`, [week])
  return result.rows
}
module.exports = { BlockError, createBlocks, removeBlock, listBlocks }
