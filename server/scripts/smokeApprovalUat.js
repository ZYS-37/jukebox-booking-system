require('dotenv').config({ quiet: true })
const assert = require('node:assert/strict')
const crypto = require('crypto')
const request = require('supertest')
const app = require('../index')
const { pool } = require('../db')
const { makeApprovalButtons } = require('../telegramApi')
const { requireUatEnvironment } = require('./uatGuard')

function signedInitData(id, token, username) {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: Number(id), first_name: 'CI', username })
  }
  const check = Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`).join('\n')
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest()
  return new URLSearchParams({ ...fields, hash: crypto.createHmac('sha256', secret).update(check).digest('hex') }).toString()
}

async function login(telegramId, username) {
  const result = await request(app).post('/api/auth/telegram/miniapp')
    .set('Origin', process.env.PUBLIC_APP_URL)
    .send({ initData: signedInitData(telegramId, process.env.TELEGRAM_BOT_TOKEN, username) })
  assert.equal(result.status, 200)
  return result.headers['set-cookie'].find(value => value.startsWith('jb_session=')).split(';')[0]
}

async function submit(cookie) {
  const result = await request(app).post('/api/onboarding')
    .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', cookie)
    .send({ display_name: 'CI Applicant' })
  assert.equal(result.status, 200)
  const row = await pool.query(
    `SELECT id FROM approval_requests WHERE user_id = $1 AND status = 'pending'`, [result.body.user.id]
  )
  return row.rows[0].id
}

async function run() {
  requireUatEnvironment()
  if (process.env.CI !== 'true') throw new Error('Approval smoke uses synthetic accounts and is CI-only.')
  process.env.OUTBOX_WORKER_ENABLED = 'false'
  process.env.TELEGRAM_WEBHOOK_SECRET = 'ci-only-webhook-secret'
  const adminId = process.env.UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID
  try {
    const adminCookie = await login(adminId, 'ci_admin')
    const memberCookie = await login('900000096', 'ci_member')
    const webRequestId = await submit(memberCookie)

    const queue = await request(app).get('/api/admin/approval-requests').set('Cookie', adminCookie)
    assert.equal(queue.status, 200)
    assert.ok(queue.body.requests.some(item => String(item.id) === String(webRequestId)))
    const nonAdminQueue = await request(app).get('/api/admin/approval-requests').set('Cookie', memberCookie)
    assert.equal(nonAdminQueue.status, 403)

    const unverified = await request(app).post(`/api/admin/approval-requests/${webRequestId}/decision`)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', adminCookie)
      .send({ action: 'approve', roster_confirmed: false })
    assert.equal(unverified.status, 400)
    const web = await request(app).post(`/api/admin/approval-requests/${webRequestId}/decision`)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', adminCookie)
      .send({ action: 'approve', roster_confirmed: true })
    assert.equal(web.status, 200)
    assert.equal(web.body.status, 'approved')
    const repeat = await request(app).post(`/api/admin/approval-requests/${webRequestId}/decision`)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', adminCookie)
      .send({ action: 'approve', roster_confirmed: true })
    assert.equal(repeat.body.alreadyDecided, true)
    const webAudit = await pool.query('SELECT action FROM approval_events WHERE request_id = $1 ORDER BY id', [webRequestId])
    assert.deepEqual(webAudit.rows.map(row => row.action), ['approved'])
    const member = await pool.query('SELECT user_id FROM approval_requests WHERE id = $1', [webRequestId])
    const memberId = member.rows[0].user_id
    const nameSearch = await request(app).get('/api/admin/users')
      .query({ status: 'approved', q: 'CI APPLICANT' }).set('Cookie', adminCookie)
    assert.equal(nameSearch.status, 200)
    assert.ok(nameSearch.body.users.some(user => user.id === memberId))
    const handleSearch = await request(app).get('/api/admin/users')
      .query({ status: 'approved', q: '@CI_MEMBER' }).set('Cookie', adminCookie)
    assert.ok(handleSearch.body.users.some(user => user.id === memberId))
    const noMatches = await request(app).get('/api/admin/users')
      .query({ status: 'approved', q: 'no-such-telegram-handle' }).set('Cookie', adminCookie)
    assert.deepEqual(noMatches.body.users, [])
    const forbiddenStatus = await request(app).post(`/api/admin/users/${memberId}/status`)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', memberCookie)
      .send({ action: 'suspend' })
    assert.equal(forbiddenStatus.status, 403)
    const soleAdmin = await pool.query('SELECT id FROM users WHERE telegram_user_id = $1', [adminId])
    const selfSuspend = await request(app).post(`/api/admin/users/${soleAdmin.rows[0].id}/status`)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', adminCookie)
      .send({ action: 'suspend' })
    assert.equal(selfSuspend.status, 409)
    const suspended = await request(app).post(`/api/admin/users/${memberId}/status`)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', adminCookie)
      .send({ action: 'suspend' })
    assert.equal(suspended.status, 200)
    assert.equal(suspended.body.status, 'suspended')
    const suspendedList = await request(app).get('/api/admin/users?status=suspended').set('Cookie', adminCookie)
    assert.equal(suspendedList.status, 200)
    assert.ok(suspendedList.body.users.some(user => user.id === memberId))
    const suspendedSearch = await request(app).get('/api/admin/users')
      .query({ status: 'suspended', q: 'ci_member' }).set('Cookie', adminCookie)
    assert.ok(suspendedSearch.body.users.some(user => user.id === memberId))
    const oldSession = await request(app).get('/api/session').set('Cookie', memberCookie)
    assert.equal(oldSession.body.authenticated, false)
    const restored = await request(app).post(`/api/admin/users/${memberId}/status`)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', adminCookie)
      .send({ action: 'restore' })
    assert.equal(restored.status, 200)
    assert.equal(restored.body.status, 'approved')
    const statusAudit = await pool.query(
      `SELECT action FROM approval_events WHERE user_id = $1 AND request_id IS NULL ORDER BY id`, [memberId]
    )
    assert.deepEqual(statusAudit.rows.map(row => row.action), ['suspended', 'restored'])

    const restoredMemberCookie = await login('900000096', 'ci_member')
    const rolePath = `/api/admin/users/${memberId}/admin-role`
    const soleAdminRole = await request(app).post(`/api/admin/users/${soleAdmin.rows[0].id}/admin-role`)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', adminCookie).send({ action: 'revoke' })
    assert.equal(soleAdminRole.status, 409)
    const forbiddenRole = await request(app).post(rolePath)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', restoredMemberCookie).send({ action: 'grant' })
    assert.equal(forbiddenRole.status, 403)
    const grantedRole = await request(app).post(rolePath)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', adminCookie).send({ action: 'grant' })
    assert.equal(grantedRole.status, 200)
    assert.equal(grantedRole.body.role, 'admin')
    assert.equal((await request(app).get('/api/admin/bands').set('Cookie', restoredMemberCookie)).status, 200)
    const revokedRole = await request(app).post(rolePath)
      .set('Origin', process.env.PUBLIC_APP_URL).set('Cookie', adminCookie).send({ action: 'revoke' })
    assert.equal(revokedRole.status, 200)
    assert.equal(revokedRole.body.role, 'individual')
    assert.equal((await request(app).get('/api/admin/bands').set('Cookie', restoredMemberCookie)).status, 403)

    const botCookie = await login('900000097', 'ci_bot_applicant')
    const botRequestId = await submit(botCookie)
    const buttons = await makeApprovalButtons(botRequestId)
    const approveData = buttons.inline_keyboard[0][0].callback_data
    const deny = await request(app).post('/api/telegram/webhook')
      .send({ callback_query: { id: 'bad-secret', from: { id: Number(adminId) }, data: approveData } })
    assert.equal(deny.status, 403)

    const originalFetch = global.fetch
    const calls = []
    global.fetch = async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) })
      return { ok: true, json: async () => ({ ok: true, result: {} }) }
    }
    try {
      const nonAdmin = await request(app).post('/api/telegram/webhook')
        .set('X-Telegram-Bot-Api-Secret-Token', process.env.TELEGRAM_WEBHOOK_SECRET)
        .send({ callback_query: { id: 'non-admin', from: { id: 900000096 }, data: approveData } })
      assert.equal(nonAdmin.status, 200)
      assert.match(calls.at(-1).body.text, /admin access required/i)
      const pending = await pool.query('SELECT status FROM approval_requests WHERE id = $1', [botRequestId])
      assert.equal(pending.rows[0].status, 'pending')

      const approved = await request(app).post('/api/telegram/webhook')
        .set('X-Telegram-Bot-Api-Secret-Token', process.env.TELEGRAM_WEBHOOK_SECRET)
        .send({ callback_query: { id: 'admin', from: { id: Number(adminId) }, data: approveData } })
      assert.equal(approved.status, 200)
      const final = await pool.query('SELECT status FROM approval_requests WHERE id = $1', [botRequestId])
      assert.equal(final.rows[0].status, 'approved')
      const botAudit = await pool.query('SELECT source, action FROM approval_events WHERE request_id = $1', [botRequestId])
      assert.deepEqual(botAudit.rows, [{ source: 'telegram', action: 'approved' }])
    } finally { global.fetch = originalFetch }
    console.log('Web and Telegram approval smoke passed.')
  } finally { await pool.end() }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
