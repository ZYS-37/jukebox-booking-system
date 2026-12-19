require('dotenv').config({ quiet: true })
const assert = require('node:assert/strict')
const crypto = require('crypto')
const request = require('supertest')
const app = require('../index')
const { pool } = require('../db')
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
  if (process.env.CI !== 'true') throw new Error('Holiday smoke is CI-only.')
  process.env.OUTBOX_WORKER_ENABLED = 'false'
  const week0 = process.env.UAT_TARGET_WEEK_MONDAY
  const normalWeek = addDays(week0, 7)
  const holidayWeek = addDays(week0, 21)
  const unselectedWeek = addDays(week0, 28)
  const slot = { slot_date: holidayWeek, slot_time: '07:00' }
  const second = { slot_date: holidayWeek, slot_time: '09:00' }
  const admin = await login(process.env.UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID, 'ci_admin')
  const leader = await login(process.env.UAT_LEADER_1_TELEGRAM_ID, 'ci_leader_one')
  const otherLeader = await login(process.env.UAT_LEADER_2_TELEGRAM_ID, 'ci_leader_two')
  const resident = await login(process.env.UAT_RESIDENT_1_TELEGRAM_ID, 'ci_resident_one')
  const bands = await request(app).get('/api/bands/mine').set('Cookie', leader)
  const bandId = bands.body.bands[0].id
  const originalNow = Date.now
  try {
    assert.equal((await post('/api/admin/booking-weeks/holiday-release', resident,
      { weeks: [holidayWeek] })).status, 403)
    assert.equal((await post('/api/admin/booking-weeks/holiday-release', admin,
      { weeks: [holidayWeek, normalWeek] })).status, 409)
    assert.equal((await pool.query('SELECT COUNT(*)::int AS total FROM booking_weeks WHERE target_week_monday = $1',
      [holidayWeek])).rows[0].total, 0)
    const released = await post('/api/admin/booking-weeks/holiday-release', admin,
      { weeks: [holidayWeek] })
    assert.equal(released.status, 200, JSON.stringify(released.body))
    assert.equal(released.body.weeks[0].alreadyReleased, false)
    assert.equal((await post('/api/admin/booking-weeks/holiday-release', admin,
      { weeks: [holidayWeek] })).body.weeks[0].alreadyReleased, true)
    assert.equal((await post('/api/individual-booking-requests', resident,
      { slot_date: unselectedWeek, slot_time: '07:00' })).status, 409)
    const start = Date.parse(`${holidayWeek}T07:00:00+08:00`)
    Date.now = () => start - 72 * 3600000 + 1
    assert.equal((await post('/api/individual-booking-requests', resident, slot)).status, 409)
    Date.now = originalNow
    const individual = await post('/api/individual-booking-requests', resident, slot)
    assert.equal(individual.status, 201)
    assert.equal((await post('/api/holiday-booking-requests', otherLeader,
      { band_id: bandId, ...slot })).status, 403)
    const band = await post('/api/holiday-booking-requests', leader,
      { band_id: bandId, ...slot })
    assert.equal(band.status, 201, JSON.stringify(band.body))
    const schedule = await request(app).get(`/api/bookings?week=${holidayWeek}`).set('Cookie', resident)
    assert.deepEqual(schedule.body.pending_requests
      .filter(item => item.slot_date === holidayWeek && item.slot_time === '07:00')
      .map(item => item.requester_name).sort(), ['@ci_resident_one', 'UAT Band 1'])
    const pending = await request(app).get(`/api/admin/booking-requests?week=${holidayWeek}`)
      .set('Cookie', admin)
    assert.equal(pending.body.requests.filter(item => item.slot_date === holidayWeek &&
      item.slot_time === '07:00').length, 2)
    const decision = await post(`/api/admin/booking-requests/${band.body.requestId}/decision`,
      admin, { action: 'approve' })
    assert.equal(decision.body.status, 'approved')
    assert.equal((await pool.query('SELECT booking_type, status FROM bookings WHERE id = $1',
      [decision.body.bookingId])).rows[0].booking_type, 'band')
    assert.equal((await pool.query('SELECT status FROM booking_requests WHERE id = $1',
      [individual.body.requestId])).rows[0].status, 'unavailable')
    assert.equal((await post(`/api/bookings/${decision.body.bookingId}/release`, otherLeader)).status, 403)
    assert.equal((await post(`/api/bookings/${decision.body.bookingId}/release`, leader)).body.status, 'released')
    assert.equal((await post('/api/individual-booking-requests', resident, slot)).status, 201)
    const waiting = await post('/api/individual-booking-requests', resident, second)
    assert.equal(waiting.status, 201)
    assert.equal((await post(`/api/admin/booking-weeks/${holidayWeek}/close`, admin)).body.status, 'closed')
    assert.equal((await post('/api/holiday-booking-requests', leader,
      { band_id: bandId, ...second })).status, 409)
    const decidedAfterClose = await post(`/api/admin/booking-requests/${waiting.body.requestId}/decision`,
      admin, { action: 'approve' })
    assert.equal(decidedAfterClose.body.status, 'approved')
    assert.equal((await pool.query(`SELECT mode, phase FROM booking_weeks
      WHERE target_week_monday = $1`, [holidayWeek])).rows[0].phase, 'closed')
    console.log('Holiday release, timing, band leadership, shared competition, and closure passed.')
  } finally {
    Date.now = originalNow
    await pool.end()
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
