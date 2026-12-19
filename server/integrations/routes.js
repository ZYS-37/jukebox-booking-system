const express = require('express')
const { pool } = require('../db')
const { sameOrigin, requireAdmin } = require('../auth/guards')
const { configured } = require('../calendar/sync')
const router = express.Router()
const route = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next)
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
router.get('/admin/integrations', requireAdmin, route(async (req, res) => {
  const events = await pool.query(`SELECT id, event_type, aggregate_id, status,
    attempts, next_attempt_at, last_error, created_at
    FROM outbox_events WHERE status IN ('pending','processing','failed','dead')
    ORDER BY created_at DESC LIMIT 100`)
  const summary = await pool.query(`SELECT status, COUNT(*)::int AS total FROM outbox_events
    WHERE status IN ('pending','processing','failed','dead') GROUP BY status`)
  res.json({ calendar_configured: configured(), summary: summary.rows, events: events.rows })
}))
router.post('/admin/integrations/:id/retry', sameOrigin, requireAdmin, route(async (req, res) => {
  if (!/^[1-9]\d*$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid event ID.' })
  const result = await pool.query(`UPDATE outbox_events SET status = 'pending', attempts = 0,
    next_attempt_at = NOW(), last_error = NULL
    WHERE id = $1 AND status IN ('failed','dead') RETURNING id`, [req.params.id])
  if (!result.rows[0]) return res.status(409).json({ error: 'This event is not failed or dead.' })
  res.json({ id: String(result.rows[0].id), status: 'pending' })
}))
module.exports = router
