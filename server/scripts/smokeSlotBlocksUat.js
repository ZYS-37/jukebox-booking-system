require('dotenv').config({ quiet: true })
const assert = require('node:assert/strict')
const crypto = require('crypto')
const request = require('supertest')
const app = require('../index')
const { pool } = require('../db')
const { addDays } = require('../bidding/dates')
const { requireUatEnvironment } = require('./uatGuard')
const { dispatchOutbox } = require('../outboxWorker')

function signedInitData(id, username) {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: Number(id), first_name: 'CI', username }) }
  const check = Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`).join('\n')
  const secret = crypto.createHmac('sha256', 'WebAppData').update(process.env.TELEGRAM_BOT_TOKEN).digest()
  return new URLSearchParams({ ...fields,
    hash: crypto.createHmac('sha256', secret).update(check).digest('hex') }).toString()
}
async function login(id, name) {
  const response = await request(app).post('/api/auth/telegram/miniapp')
    .set('Origin', process.env.PUBLIC_APP_URL).send({ initData: signedInitData(id, name) })
  assert.equal(response.status, 200)
  return response.headers['set-cookie'].find(value => value.startsWith('jb_session=')).split(';')[0]
}
const post = (path, cookie, body = {}) => request(app).post(path)
  .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', cookie).send(body)

async function run() {
  requireUatEnvironment()
  if (process.env.CI !== 'true') throw new Error('Slot block smoke is CI-only.')
  process.env.OUTBOX_WORKER_ENABLED = 'false'
  const week = process.env.UAT_TARGET_WEEK_MONDAY
  const date = addDays(week, 2)
  const admin = await login(process.env.UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID, 'ci_admin')
  const resident = await login(process.env.UAT_RESIDENT_1_TELEGRAM_ID, 'ci_resident_one')
  const leader = await login(process.env.UAT_LEADER_1_TELEGRAM_ID, 'ci_leader_one')
  const pending = await post('/api/individual-booking-requests', resident,
    { slot_date: date, slot_time: '17:00' })
  assert.equal(pending.status, 201)
  const forbidden = await post('/api/admin/slot-blocks', resident,
    { slot_date: date, slot_times: ['17:00'], label: 'Hall event' })
  assert.equal(forbidden.status, 403)
  const confirmed = (await pool.query(`SELECT slot_date::text AS slot_date,
    left(slot_time::text, 5) AS slot_time FROM bookings
    WHERE status = 'confirmed' AND slot_date BETWEEN $1::date AND $1::date + 6
    ORDER BY id LIMIT 1`, [week])).rows[0]
  assert.ok(confirmed)
  const conflict = await post('/api/admin/slot-blocks', admin,
    { slot_date: confirmed.slot_date, slot_times: ['21:00', confirmed.slot_time], label: 'Hall event' })
  assert.equal(conflict.status, 409)
  assert.equal((await pool.query(`SELECT COUNT(*)::int AS total FROM slot_blocks
    WHERE slot_date = $1 AND removed_at IS NULL`, [confirmed.slot_date])).rows[0].total, 0)
  const created = await post('/api/admin/slot-blocks', admin,
    { slot_date: date, slot_times: ['13:00', '17:00'], label: 'Hall event' })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  assert.equal(created.body.blocks.length, 2)
  assert.equal((await pool.query('SELECT status FROM booking_requests WHERE id = $1',
    [pending.body.requestId])).rows[0].status, 'unavailable')
  assert.equal((await post('/api/individual-booking-requests', resident,
    { slot_date: date, slot_time: '13:00' })).status, 409)
  const schedule = await request(app).get(`/api/bookings?week=${week}`).set('Cookie', resident)
  assert.equal(schedule.body.blocks.find(item => item.slot_date === date &&
    item.slot_time === '13:00').label, 'Hall event')
  const band = await request(app).get('/api/bands/mine').set('Cookie', leader)
  const bidWeek = addDays(week, 7)
  assert.equal((await post('/api/admin/slot-blocks', admin,
    { slot_date: bidWeek, slot_times: ['13:00'], label: 'Hall event' })).status, 201)
  const bid = await request(app).put(`/api/bands/${band.body.bands[0].id}/bids/${bidWeek}`)
    .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', leader).send({ choices: [
      { slot_date: bidWeek, slot_time: '13:00' },
      { slot_date: bidWeek, slot_time: '15:00' },
      { slot_date: bidWeek, slot_time: '19:00' }
    ] })
  assert.equal(bid.status, 409)
  assert.match(bid.body.error, /blocked/)
  const removed = await post(`/api/admin/slot-blocks/${created.body.blocks[0].id}/remove`, admin)
  assert.equal(removed.body.status, 'removed')
  assert.equal((await post('/api/individual-booking-requests', resident,
    { slot_date: date, slot_time: '13:00' })).status, 201)
  const bookingsBeforeRetry = (await pool.query("SELECT COUNT(*)::int AS total FROM bookings WHERE status = 'confirmed'")).rows[0].total
  const failedEvent = await pool.query(`INSERT INTO outbox_events
    (event_type, aggregate_id, deduplication_key, next_attempt_at)
    VALUES ('slice6.transient_failure', 'ci', $1, NOW() - INTERVAL '1 year') RETURNING id`,
  [`ci-retry:${Date.now()}`])
  const eventId = failedEvent.rows[0].id
  process.env.OUTBOX_WORKER_ENABLED = 'true'
  await dispatchOutbox({ limit: 1 })
  assert.equal((await pool.query('SELECT status FROM outbox_events WHERE id = $1',
    [eventId])).rows[0].status, 'failed')
  assert.equal((await post(`/api/admin/integrations/${eventId}/retry`, resident)).status, 403)
  assert.equal((await post(`/api/admin/integrations/${eventId}/retry`, admin)).body.status, 'pending')
  await pool.query(`UPDATE outbox_events SET event_type = 'slot.availability_changed',
    next_attempt_at = NOW() - INTERVAL '1 year' WHERE id = $1`, [eventId])
  await dispatchOutbox({ limit: 1 })
  assert.equal((await pool.query('SELECT status FROM outbox_events WHERE id = $1',
    [eventId])).rows[0].status, 'delivered')
  assert.equal((await pool.query("SELECT COUNT(*)::int AS total FROM bookings WHERE status = 'confirmed'")).rows[0].total,
    bookingsBeforeRetry)
  console.log('Event blocks and failed outbox retry passed.')
  await pool.end()
}
run().catch(error => { console.error(error); process.exitCode = 1; pool.end() })
