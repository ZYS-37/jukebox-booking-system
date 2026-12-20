require('dotenv').config({ quiet: true })
const { pool } = require('../db')
const { createBlocks, removeBlock } = require('../booking/blocks')
const { SLOT_TIMES, mondayOf } = require('../bidding/dates')
const { requireUatEnvironment } = require('./uatGuard')

async function dispatch() {
  if (!process.env.CRON_SECRET) throw new Error('CRON_SECRET is required.')
  const response = await fetch('https://jukebox-booking-system-pq8b.vercel.app/api/internal/outbox', {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }
  })
  if (!response.ok) throw new Error(`UAT outbox worker returned HTTP ${response.status}.`)
  return response.json()
}
async function delivered(blockId, transition) {
  const result = await pool.query(`SELECT status, last_error FROM outbox_events
    WHERE deduplication_key = $1`, [`calendar-block:${blockId}:${transition}`])
  if (result.rows[0]?.status !== 'delivered') {
    throw new Error(`Calendar ${transition} delivery: ${result.rows[0]?.status || 'missing'} ${result.rows[0]?.last_error || ''}`)
  }
}
async function run() {
  requireUatEnvironment()
  const date = process.env.UAT_CALENDAR_TEST_DATE
  const time = process.env.UAT_CALENDAR_TEST_TIME
  if (!mondayOf(date) || !SLOT_TIMES.includes(time) ||
      Date.parse(`${date}T${time}:00+08:00`) - Date.now() < 72 * 3600000) {
    throw new Error('Choose a valid UAT test slot at least 72 hours ahead.')
  }
  const occupied = await pool.query(`SELECT
    (SELECT COUNT(*)::int FROM bookings WHERE slot_date = $1 AND slot_time = $2 AND status = 'confirmed') AS bookings,
    (SELECT COUNT(*)::int FROM slot_blocks WHERE slot_date = $1 AND slot_time = $2 AND removed_at IS NULL) AS blocks,
    (SELECT COUNT(*)::int FROM booking_requests WHERE slot_date = $1 AND slot_time = $2 AND status = 'pending') AS pending`,
  [date, time])
  if (Object.values(occupied.rows[0]).some(Boolean)) throw new Error('Test slot has live activity.')
  const admin = await pool.query(`SELECT id FROM users WHERE role = 'admin' AND status = 'approved' ORDER BY id LIMIT 1`)
  if (!admin.rows[0]) throw new Error('No approved UAT admin.')
  let blockId
  try {
    const result = await createBlocks({ actorId: admin.rows[0].id,
      slotDate: date, slotTimes: [time], label: 'UAT Calendar sync test' })
    blockId = result.blocks[0].id
    await dispatch()
    await delivered(blockId, 'created')
    console.log(`Calendar block ${blockId} created and delivered.`)
  } finally {
    if (blockId) {
      await removeBlock({ actorId: admin.rows[0].id, blockId })
      await dispatch()
      await delivered(blockId, 'removed')
      console.log(`Calendar block ${blockId} removed and deletion delivered.`)
    }
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1 })
  .finally(() => pool.end())
