const crypto = require('crypto')
const { pool, withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')
const { isMonday, weekStartFor } = require('../bidding/dates')

class HolidayError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}

async function requireAdmin(client, actorId) {
  const result = await client.query(
    "SELECT id FROM users WHERE id = $1 AND role = 'admin' AND status = 'approved'", [actorId])
  if (!result.rows[0]) throw new HolidayError('Approved admin access required.', 403)
}
function validateWeeks(weeks) {
  if (!Array.isArray(weeks) || weeks.length < 1 || weeks.length > 12 ||
      new Set(weeks).size !== weeks.length || weeks.some(week => !isMonday(week) ||
        weekStartFor(week).getTime() <= Date.now())) {
    throw new HolidayError('Choose 1–12 distinct future Monday dates.')
  }
  return [...weeks].sort()
}
async function hasNormalActivity(client, week) {
  const result = await client.query(`SELECT
    EXISTS(SELECT 1 FROM bidding_windows WHERE target_week_monday = $1 AND status = 'open') AS open_window,
    EXISTS(SELECT 1 FROM bids WHERE target_week_monday = $1) AS bids,
    EXISTS(SELECT 1 FROM allocation_runs WHERE target_week_monday = $1) AS allocations,
    EXISTS(SELECT 1 FROM bookings WHERE slot_date BETWEEN $1::date AND $1::date + 6) AS bookings`, [week])
  return Object.values(result.rows[0]).some(Boolean)
}
async function releaseHolidayWeeks({ weeks, actorId }) {
  const dates = validateWeeks(weeks)
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const released = []
    for (const week of dates) {
      const existing = await client.query(
        'SELECT mode, phase FROM booking_weeks WHERE target_week_monday = $1 FOR UPDATE', [week])
      const state = existing.rows[0]
      if (state?.mode === 'normal' && (state.phase !== 'closed' ||
          await hasNormalActivity(client, week))) {
        throw new HolidayError(`Week ${week} has normal bidding, allocation, or booking activity.`, 409)
      }
      if (!state && await hasNormalActivity(client, week)) {
        throw new HolidayError(`Week ${week} has booking activity.`, 409)
      }
      if (state?.mode === 'holiday' && state.phase === 'holiday_released') {
        released.push({ week, alreadyReleased: true })
        continue
      }
      await client.query(`INSERT INTO booking_weeks
        (target_week_monday, mode, phase, released_by, released_at)
        VALUES ($1, 'holiday', 'holiday_released', $2, NOW())
        ON CONFLICT (target_week_monday) DO UPDATE SET mode = 'holiday',
          phase = 'holiday_released', released_by = $2, released_at = NOW(), updated_at = NOW()`,
        [week, actorId])
      await appendOutboxEvent(client, { type: 'week.holiday_released', aggregateId: week,
        deduplicationKey: `holiday-released:${week}:${crypto.randomUUID()}`,
        payload: { week, actorUserId: actorId } })
      released.push({ week, alreadyReleased: false })
    }
    return { weeks: released }
  })
}
async function closeHolidayWeek({ week, actorId }) {
  if (!isMonday(week)) throw new HolidayError('Choose a valid Monday.')
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const result = await client.query(
      'SELECT mode, phase FROM booking_weeks WHERE target_week_monday = $1 FOR UPDATE', [week])
    const state = result.rows[0]
    if (!state || state.mode !== 'holiday') throw new HolidayError('Holiday week not found.', 404)
    if (state.phase === 'closed') return { week, status: 'closed', alreadyClosed: true }
    await client.query(`UPDATE booking_weeks SET phase = 'closed', updated_at = NOW()
      WHERE target_week_monday = $1`, [week])
    await appendOutboxEvent(client, { type: 'week.holiday_closed', aggregateId: week,
      deduplicationKey: `holiday-closed:${week}:${crypto.randomUUID()}`,
      payload: { week, actorUserId: actorId } })
    return { week, status: 'closed', alreadyClosed: false }
  })
}
module.exports = { HolidayError, releaseHolidayWeeks, closeHolidayWeek }
