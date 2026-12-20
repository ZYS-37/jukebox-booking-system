const express = require('express')
const { pool } = require('../db')
const { sameOrigin, requireAdmin } = require('../auth/guards')
const { ApprovalError, decideApproval, changeAccountStatus, changeAdminRole } = require('./service')
const { dispatchOutbox } = require('../outboxWorker')

const router = express.Router()
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next)
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next() })

router.get('/approval-requests', requireAdmin, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT r.id, r.status, r.created_at, r.decided_at,
            u.telegram_user_id, u.telegram_username, u.display_name
     FROM approval_requests r JOIN users u ON u.id = r.user_id
     WHERE r.status = 'pending' ORDER BY r.created_at ASC, r.id ASC LIMIT 100`
  )
  res.json({ requests: result.rows.map(row => ({ ...row, telegram_user_id: String(row.telegram_user_id) })) })
}))

router.post('/approval-requests/:id/decision', sameOrigin, requireAdmin, asyncRoute(async (req, res) => {
  const result = await decideApproval({
    requestId: req.params.id, actorUserId: req.actor.id, action: req.body?.action,
    source: 'web', rosterConfirmed: req.body?.roster_confirmed === true,
    reason: req.body?.reason
  })
  await dispatchOutbox({ limit: 8 }).catch(error => console.error('Immediate outbox dispatch failed:', error))
  res.json(result)
}))

router.get('/users', requireAdmin, asyncRoute(async (req, res) => {
  const status = req.query.status
  if (!['approved', 'suspended'].includes(status)) {
    return res.status(400).json({ error: 'Choose approved or suspended accounts.' })
  }
  const search = typeof req.query.q === 'string' ? req.query.q.trim() : ''
  if (search.length > 80) return res.status(400).json({ error: 'Search must be 80 characters or less.' })
  const handleSearch = search.startsWith('@') ? search.slice(1) : search
  const result = await pool.query(
    `SELECT id, telegram_user_id, telegram_username, display_name, role, status
     FROM users WHERE status = $1
       AND ($2::text = '' OR position(lower($2) in lower(display_name)) > 0
         OR ($3::text <> '' AND position(lower($3) in lower(COALESCE(telegram_username, ''))) > 0))
     ORDER BY display_name, id LIMIT 100`, [status, search, handleSearch]
  )
  res.json({ users: result.rows.map(row => ({ ...row, telegram_user_id: String(row.telegram_user_id) })) })
}))

router.post('/users/:id/status', sameOrigin, requireAdmin, asyncRoute(async (req, res) => {
  const result = await changeAccountStatus({
    userId: req.params.id, actorUserId: req.actor.id, action: req.body?.action,
    source: 'web', reason: req.body?.reason
  })
  await dispatchOutbox({ limit: 8 }).catch(error => console.error('Immediate outbox dispatch failed:', error))
  res.json(result)
}))

router.post('/users/:id/admin-role', sameOrigin, requireAdmin, asyncRoute(async (req, res) => {
  res.json(await changeAdminRole({
    userId: req.params.id, actorUserId: req.actor.id, action: req.body?.action
  }))
}))

router.use((error, req, res, next) => {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  next(error)
})

module.exports = router
