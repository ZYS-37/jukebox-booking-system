const express = require('express')
const { pool } = require('../db')
const { sameOrigin, requireAdmin } = require('../auth/guards')
const { ApprovalError, decideApproval } = require('./service')
const { dispatchOutbox } = require('../outboxWorker')

const router = express.Router()
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next)
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next() })

router.get('/approval-requests', requireAdmin, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT r.id, r.status, r.created_at, r.decided_at,
            u.telegram_user_id, u.telegram_username, u.display_name, u.is_mr_certified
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

router.use((error, req, res, next) => {
  if (error instanceof ApprovalError) return res.status(error.status).json({ error: error.message })
  next(error)
})

module.exports = router
