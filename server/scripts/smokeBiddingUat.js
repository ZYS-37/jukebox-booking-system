require('dotenv').config({ quiet: true })
const assert = require('node:assert/strict')
const crypto = require('crypto')
const request = require('supertest')
const app = require('../index')
const { pool } = require('../db')
const { addDays } = require('../bidding/dates')
const { requireUatEnvironment } = require('./uatGuard')

function signedInitData(id, username) {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: Number(id), first_name: 'CI', username })
  }
  const check = Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`).join('\n')
  const secret = crypto.createHmac('sha256', 'WebAppData').update(process.env.TELEGRAM_BOT_TOKEN).digest()
  return new URLSearchParams({ ...fields, hash: crypto.createHmac('sha256', secret).update(check).digest('hex') }).toString()
}

async function login(id, username) {
  const response = await request(app).post('/api/auth/telegram/miniapp')
    .set('Origin', process.env.PUBLIC_APP_URL).send({ initData: signedInitData(id, username) })
  assert.equal(response.status, 200)
  return response.headers['set-cookie'].find(value => value.startsWith('jb_session=')).split(';')[0]
}

async function post(path, cookie, body) {
  return request(app).post(path).set('Origin', process.env.PUBLIC_APP_URL)
    .set('Cookie', cookie).send(body || {})
}

async function put(path, cookie, body) {
  return request(app).put(path).set('Origin', process.env.PUBLIC_APP_URL)
    .set('Cookie', cookie).send(body)
}

async function run() {
  requireUatEnvironment()
  if (process.env.CI !== 'true') throw new Error('Bidding smoke changes synthetic accounts and is CI-only.')
  process.env.OUTBOX_WORKER_ENABLED = 'false'
  const week = process.env.UAT_TARGET_WEEK_MONDAY
  const next = addDays(week, 7)
  try {
    const admin = await login(process.env.UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID, 'ci_admin')
    const leader1 = await login(process.env.UAT_LEADER_1_TELEGRAM_ID, 'ci_leader_one')
    const leader2 = await login(process.env.UAT_LEADER_2_TELEGRAM_ID, 'ci_leader_two')
    const firstBands = await request(app).get('/api/bands/mine').set('Cookie', leader1)
    const secondBands = await request(app).get('/api/bands/mine').set('Cookie', leader2)
    assert.equal(firstBands.status, 200)
    assert.equal(secondBands.status, 200)
    const band1 = firstBands.body.bands[0].id
    const band2 = secondBands.body.bands[0].id
    assert.notEqual(band1, band2)
    const slots1 = ['07:00', '09:00', '11:00'].map(time => ({ slot_date: week, slot_time: time }))
    const slots2 = ['07:00', '09:00', '13:00'].map(time => ({ slot_date: week, slot_time: time }))
    assert.equal((await put(`/api/bands/${band1}/bids/${week}`, leader2, { choices: slots1 })).status, 403)
    assert.equal((await put(`/api/bands/${band1}/bids/${week}`, leader1, { choices: [slots1[0], slots1[0], slots1[2]] })).status, 400)
    assert.equal((await put(`/api/bands/${band1}/bids/${week}`, leader1, { choices: slots1 })).status, 200)
    assert.equal((await put(`/api/bands/${band2}/bids/${week}`, leader2, { choices: slots2 })).status, 200)
    const submitted = await request(app).get(`/api/bands/${band1}/bids/${week}`).set('Cookie', leader1)
    assert.deepEqual(submitted.body.bids.map(bid => bid.bid_value), [3, 2, 1])
    assert.equal((await post(`/api/admin/bidding-windows/${week}/close`, admin)).status, 200)
    assert.equal((await put(`/api/bands/${band1}/bids/${week}`, leader1, { choices: slots1 })).status, 409)

    const firstPreview = await post('/api/admin/allocation-runs', admin, { week })
    assert.equal(firstPreview.status, 201)
    assert.equal((await post(`/api/admin/bidding-windows/${week}/open`, admin)).status, 200)
    assert.equal((await post(`/api/admin/allocation-runs/${firstPreview.body.runId}/finalize`, admin)).status, 409)
    assert.equal((await post(`/api/admin/bidding-windows/${week}/close`, admin)).status, 200)
    const preview = await post('/api/admin/allocation-runs', admin, { week })
    assert.equal(preview.status, 201)
    const runId = preview.body.runId
    const review = await request(app).get(`/api/admin/allocation-runs/${runId}`).set('Cookie', admin)
    assert.equal(review.status, 200)
    assert.equal(review.body.run.bid_snapshot.length, 6)
    const firstResult = review.body.run.results.find(result => result.suggested_band_id !== null)
    const secondResult = review.body.run.results.find(result => result.suggested_band_id !== null && result.id !== firstResult.id)
    assert.ok(firstResult)
    assert.ok(secondResult)
    assert.equal((await put(`/api/admin/allocation-runs/${runId}/results/${secondResult.id}`, admin,
      { final_band_id: firstResult.suggested_band_id, reason: 'Try a duplicate winner' })).status, 409)
    await pool.query('UPDATE allocation_results SET final_band_id = $1 WHERE id = $2',
      [firstResult.suggested_band_id, secondResult.id])
    assert.equal((await post(`/api/admin/allocation-runs/${runId}/finalize`, admin)).status, 409)
    await pool.query('UPDATE allocation_results SET final_band_id = $1 WHERE id = $2',
      [secondResult.suggested_band_id, secondResult.id])
    assert.equal((await put(`/api/admin/allocation-runs/${runId}/results/${firstResult.id}`, admin,
      { final_band_id: null, reason: '' })).status, 400)
    assert.equal((await put(`/api/admin/allocation-runs/${runId}/results/${firstResult.id}`, admin,
      { final_band_id: null, reason: 'UAT review of override' })).status, 200)
    assert.equal((await put(`/api/admin/allocation-runs/${runId}/results/${firstResult.id}`, admin,
      { final_band_id: firstResult.suggested_band_id })).status, 200)
    const conflictSlot = review.body.run.results.filter(result => result.suggested_band_id !== null).at(-1)
    const resident = await pool.query('SELECT id FROM users WHERE telegram_user_id = $1',
      [process.env.UAT_RESIDENT_1_TELEGRAM_ID])
    const conflict = await pool.query(
      `INSERT INTO bookings (booking_type, user_id, slot_date, slot_time, status)
       VALUES ('individual', $1, $2, $3, 'confirmed') RETURNING id`,
      [resident.rows[0].id, conflictSlot.slot_date, conflictSlot.slot_time]
    )
    const blockedFinalize = await post(`/api/admin/allocation-runs/${runId}/finalize`, admin)
    assert.equal(blockedFinalize.status, 409)
    const rolledBack = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM bookings WHERE allocation_run_id = $1) AS new_bookings,
              (SELECT phase FROM booking_weeks WHERE target_week_monday = $2) AS phase,
              (SELECT COUNT(*)::int FROM booking_weeks WHERE target_week_monday = $3) AS next_weeks`,
      [runId, week, next]
    )
    assert.deepEqual(rolledBack.rows[0], { new_bookings: 0, phase: 'band_bidding', next_weeks: 0 })
    await pool.query('DELETE FROM bookings WHERE id = $1', [conflict.rows[0].id])
    const finalized = await post(`/api/admin/allocation-runs/${runId}/finalize`, admin)
    assert.equal(finalized.status, 200, JSON.stringify(finalized.body))
    assert.equal(finalized.body.week, week)
    assert.equal(finalized.body.nextWeek, next)
    assert.equal(finalized.body.confirmedBookings, 2)
    assert.equal((await post(`/api/admin/allocation-runs/${runId}/finalize`, admin)).status, 409)

    const bookings = await pool.query(
      `SELECT band_id, COUNT(*)::int AS total FROM bookings
       WHERE allocation_run_id = $1 AND status = 'confirmed' GROUP BY band_id`, [runId]
    )
    assert.ok(bookings.rows.length > 0)
    assert.ok(bookings.rows.every(row => row.total <= 1))
    const states = await request(app).get('/api/booking-weeks').set('Cookie', leader1)
    assert.equal(states.body.weeks.find(item => item.week === week).phase, 'individual_open')
    assert.equal(states.body.weeks.find(item => item.week === next).bidding_open, true)
    const nextChoices = ['07:00', '09:00', '11:00'].map(time => ({ slot_date: next, slot_time: time }))
    assert.equal((await put(`/api/bands/${band1}/bids/${next}`, leader1, { choices: nextChoices })).status, 200)
    const outbox = await pool.query(`SELECT COUNT(*)::int AS total FROM outbox_events WHERE event_type = 'week.handoff'`)
    assert.equal(outbox.rows[0].total, 1)
    const owned = await pool.query(
      `SELECT id, band_id FROM bookings WHERE allocation_run_id = $1 AND status = 'confirmed'
       ORDER BY id LIMIT 1`, [runId]
    )
    const releasedBooking = owned.rows[0]
    const ownerCookie = releasedBooking.band_id === band1 ? leader1 : leader2
    const otherCookie = releasedBooking.band_id === band1 ? leader2 : leader1
    assert.equal((await post(`/api/bookings/${releasedBooking.id}/release`, otherCookie)).status, 403)
    const released = await post(`/api/bookings/${releasedBooking.id}/release`, ownerCookie)
    assert.equal(released.status, 200)
    assert.equal(released.body.status, 'released')
    const repeated = await post(`/api/bookings/${releasedBooking.id}/release`, ownerCookie)
    assert.equal(repeated.body.alreadyReleased, true)
    const history = await pool.query(
      `SELECT COUNT(*)::int AS total FROM booking_events
       WHERE booking_id = $1 AND event_type = 'released'`, [releasedBooking.id]
    )
    assert.equal(history.rows[0].total, 1)
    const available = await request(app).get(`/api/bookings?week=${week}`).set('Cookie', leader1)
    assert.equal(available.body.bookings.length, finalized.body.confirmedBookings - 1)
    const originalBand = firstBands.body.bands[0]
    const editPath = `/api/admin/bands/${band1}`
    const leader2User = await pool.query('SELECT id FROM users WHERE telegram_user_id = $1',
      [process.env.UAT_LEADER_2_TELEGRAM_ID])
    const edited = { name: originalBand.name + ' Edited', band_type: 'cbtr',
      leader_user_id: leader2User.rows[0].id }
    assert.equal((await put(editPath, leader1, edited)).status, 403)
    assert.equal((await put(editPath, admin, { ...edited, leader_user_id: 999999 })).status, 409)
    assert.equal((await put(editPath, admin, { ...edited, name: secondBands.body.bands[0].name })).status, 409)
    const updated = await put(editPath, admin, edited)
    assert.equal(updated.status, 200, JSON.stringify(updated.body))
    assert.equal(updated.body.band.name, edited.name)
    assert.equal(updated.body.band.band_type, 'cbtr')
    assert.ok((await request(app).get('/api/bands/mine').set('Cookie', leader2)).body.bands
      .some(item => item.id === band1))
    assert.ok(!(await request(app).get('/api/bands/mine').set('Cookie', leader1)).body.bands
      .some(item => item.id === band1))
    const rescored = await request(app).get(`/api/bands/${band1}/bids/${next}`).set('Cookie', leader2)
    assert.deepEqual(rescored.body.bids.map(bid => bid.bid_value), [4, 3, 2])
    const restored = await put(editPath, admin, { name: originalBand.name,
      band_type: originalBand.band_type, leader_user_id: originalBand.leader_user_id })
    assert.equal(restored.status, 200, JSON.stringify(restored.body))
    const membership = await pool.query(
      "SELECT user_id FROM band_members WHERE band_id = $1 AND member_role = 'leader'", [band1])
    assert.deepEqual(membership.rows.map(row => row.user_id), [originalBand.leader_user_id])
    const originalScores = await request(app).get(`/api/bands/${band1}/bids/${next}`).set('Cookie', leader1)
    assert.deepEqual(originalScores.body.bids.map(bid => bid.bid_value), [3, 2, 1])
    console.log('Band bidding, seeded preview, atomic week handoff, and leader release passed.')
  } finally { await pool.end() }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
