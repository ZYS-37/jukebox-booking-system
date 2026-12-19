require('dotenv').config({ quiet: true })
const assert = require('node:assert/strict')
const crypto = require('crypto')
const request = require('supertest')
const app = require('../index')
const { pool } = require('../db')
const { expirePending } = require('../booking/service')
const { makeBookingRequestButtons } = require('../telegramApi')
const { addDays } = require('../bidding/dates')
const { requireUatEnvironment } = require('./uatGuard')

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
  if (process.env.CI !== 'true') throw new Error('Booking request smoke changes synthetic accounts and is CI-only.')
  process.env.OUTBOX_WORKER_ENABLED = 'false'
  const week = process.env.UAT_TARGET_WEEK_MONDAY
  const date = addDays(week, 1)
  const slot = { slot_date: date, slot_time: '07:00' }
  const second = { slot_date: date, slot_time: '09:00' }
  const admin = await login(process.env.UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID, 'ci_admin')
  const first = await login(process.env.UAT_RESIDENT_1_TELEGRAM_ID, 'ci_resident_one')
  const other = await login(process.env.UAT_RESIDENT_2_TELEGRAM_ID, 'ci_resident_two')
  const third = await login(process.env.UAT_MEMBER_3_TELEGRAM_ID, 'ci_member_three')
  const originalNow = Date.now
  try {
    const thirdRequest = await post('/api/individual-booking-requests', third,
      { slot_date: date, slot_time: '11:00' })
    assert.equal(thirdRequest.status, 201)
    assert.equal((await post(`/api/booking-requests/${thirdRequest.body.requestId}/withdraw`, third)).status, 200)
    const adminRequest = await post('/api/individual-booking-requests', admin,
      { slot_date: date, slot_time: '13:00' })
    assert.equal(adminRequest.status, 201)
    assert.equal((await post(`/api/booking-requests/${adminRequest.body.requestId}/withdraw`, admin)).status, 200)
    const firstUser = (await pool.query('SELECT id FROM users WHERE telegram_user_id = $1',
      [process.env.UAT_RESIDENT_1_TELEGRAM_ID])).rows[0].id
    await pool.query("UPDATE users SET status = 'pending' WHERE id = $1", [firstUser])
    assert.equal((await post('/api/individual-booking-requests', first, slot)).status, 403)
    await pool.query("UPDATE users SET status = 'approved' WHERE id = $1", [firstUser])
    await pool.query("UPDATE booking_weeks SET phase = 'closed' WHERE target_week_monday = $1", [week])
    assert.equal((await post('/api/individual-booking-requests', first, slot)).status, 409)
    await pool.query("UPDATE booking_weeks SET phase = 'individual_open' WHERE target_week_monday = $1", [week])
    const start = Date.parse(`${date}T07:00:00+08:00`)
    Date.now = () => start - 72 * 3600000 + 1
    assert.equal((await post('/api/individual-booking-requests', first, slot)).status, 409)
    Date.now = () => start - 72 * 3600000
    const a = await post('/api/individual-booking-requests', first, slot)
    assert.equal(a.status, 201, JSON.stringify(a.body))
    Date.now = originalNow
    const b = await post('/api/individual-booking-requests', other, slot)
    assert.equal(b.status, 201, JSON.stringify(b.body))
    assert.equal((await post('/api/individual-booking-requests', first, slot)).status, 409)
    const sharedBefore = await request(app).get(`/api/bookings?week=${week}`).set('Cookie', third)
    assert.equal(sharedBefore.status, 200)
    assert.deepEqual(
      sharedBefore.body.pending_requests
        .filter(item => item.slot_date === date && item.slot_time === '07:00')
        .map(item => item.requester_name).sort(),
      ['@ci_resident_one', '@ci_resident_two']
    )
    const queue = await request(app).get('/api/admin/booking-requests').set('Cookie', admin)
    assert.equal(queue.status, 200)
    assert.equal(queue.body.requests.filter(item => item.slot_date === date && item.slot_time === '07:00').length, 2)
    const decisions = await Promise.all([
      post(`/api/admin/booking-requests/${a.body.requestId}/decision`, admin, { action: 'approve' }),
      post(`/api/admin/booking-requests/${b.body.requestId}/decision`, admin, { action: 'approve' })
    ])
    assert.ok(decisions.every(item => item.status === 200))
    const state = await pool.query(`SELECT
      (SELECT COUNT(*)::int FROM bookings WHERE slot_date = $1 AND slot_time = $2 AND status = 'confirmed') AS confirmed,
      (SELECT COUNT(*)::int FROM booking_requests WHERE slot_date = $1 AND slot_time = $2 AND status = 'approved') AS approved,
      (SELECT COUNT(*)::int FROM booking_requests WHERE slot_date = $1 AND slot_time = $2 AND status = 'unavailable') AS unavailable`,
      [date, '07:00'])
    assert.deepEqual(state.rows[0], { confirmed: 1, approved: 1, unavailable: 1 })
    const sharedAfter = await request(app).get(`/api/bookings?week=${week}`).set('Cookie', third)
    assert.equal(sharedAfter.body.pending_requests
      .filter(item => item.slot_date === date && item.slot_time === '07:00').length, 0)
    assert.match(sharedAfter.body.bookings.find(item => item.slot_date === date &&
      item.slot_time === '07:00').booked_for, /^@ci_resident_(one|two)$/)
    const winner = decisions.find(item => item.body.status === 'approved')
    assert.equal((await post(`/api/admin/booking-requests/${winner.body.requestId}/decision`,
      admin, { action: 'approve' })).body.alreadyDecided, true)
    const owner = winner.body.requestId === a.body.requestId ? first : other
    const outsider = owner === first ? other : first
    assert.equal((await post(`/api/bookings/${winner.body.bookingId}/cancel`, outsider)).status, 403)
    Date.now = () => start - 3600000
    const cancelled = await post(`/api/bookings/${winner.body.bookingId}/cancel`, owner)
    assert.equal(cancelled.body.status, 'late_cancelled')
    Date.now = originalNow
    const withdrawn = await post('/api/individual-booking-requests', first, second)
    assert.equal(withdrawn.status, 201)
    assert.equal((await post(`/api/booking-requests/${withdrawn.body.requestId}/withdraw`, other)).status, 403)
    assert.equal((await post(`/api/booking-requests/${withdrawn.body.requestId}/withdraw`, first)).body.status, 'withdrawn')
    const reopened = await post('/api/individual-booking-requests', first, second)
    assert.equal(reopened.status, 201)
    const accepted = await post(`/api/admin/booking-requests/${reopened.body.requestId}/decision`,
      admin, { action: 'approve' })
    assert.equal(accepted.body.status, 'approved')
    assert.equal((await post(`/api/bookings/${accepted.body.bookingId}/cancel`, first)).body.status, 'cancelled')
    const releasedBandSlot = (await pool.query(`SELECT slot_date::text AS slot_date,
      left(slot_time::text, 5) AS slot_time FROM bookings WHERE status = 'released'
      AND slot_date BETWEEN $1::date AND $1::date + 6 LIMIT 1`, [week])).rows[0]
    assert.ok(releasedBandSlot)
    assert.equal((await post('/api/individual-booking-requests', first, releasedBandSlot)).status, 201)
    const botSlot = { slot_date: date, slot_time: '15:00' }
    const botRequest = await post('/api/individual-booking-requests', third, botSlot)
    assert.equal(botRequest.status, 201)
    const buttons = await makeBookingRequestButtons(botRequest.body.requestId)
    const callbackData = buttons.inline_keyboard[0][0].callback_data
    process.env.TELEGRAM_WEBHOOK_SECRET = 'ci-booking-webhook-secret'
    const originalFetch = global.fetch
    global.fetch = async () => ({ ok: true, json: async () => ({ ok: true, result: {} }) })
    try {
      const denied = await request(app).post('/api/telegram/webhook')
        .set('X-Telegram-Bot-Api-Secret-Token', process.env.TELEGRAM_WEBHOOK_SECRET)
        .send({ callback_query: { id: 'non-admin-booking', from: {
          id: Number(process.env.UAT_RESIDENT_1_TELEGRAM_ID) }, data: callbackData } })
      assert.equal(denied.status, 200)
      assert.equal((await pool.query('SELECT status FROM booking_requests WHERE id = $1',
        [botRequest.body.requestId])).rows[0].status, 'pending')
      const approvedByBot = await request(app).post('/api/telegram/webhook')
        .set('X-Telegram-Bot-Api-Secret-Token', process.env.TELEGRAM_WEBHOOK_SECRET)
        .send({ callback_query: { id: 'admin-booking', from: {
          id: Number(process.env.UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID) }, data: callbackData } })
      assert.equal(approvedByBot.status, 200)
    } finally { global.fetch = originalFetch }
    assert.equal((await pool.query('SELECT status FROM booking_requests WHERE id = $1',
      [botRequest.body.requestId])).rows[0].status, 'approved')
    assert.equal((await post(`/api/admin/booking-requests/${botRequest.body.requestId}/decision`,
      admin, { action: 'approve' })).body.alreadyDecided, true)
    const oldDate = addDays(week, -21)
    const expired = await pool.query(`INSERT INTO booking_requests
      (booking_type, requester_user_id, slot_date, slot_time)
      VALUES ('individual', $1, $2, '07:00') RETURNING id`, [firstUser, oldDate])
    assert.equal(await expirePending(10), 1)
    assert.equal((await pool.query('SELECT status FROM booking_requests WHERE id = $1',
      [expired.rows[0].id])).rows[0].status, 'expired')
    console.log('Individual requests, competing decisions, cutoff, cancellation, withdrawal, and expiry passed.')
  } finally {
    Date.now = originalNow
    await pool.end()
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
