const express = require('express')
const { sameOrigin, requireApproved, requireAdmin } = require('../auth/guards')
const { BlockError, createBlocks, removeBlock, listBlocks } = require('./blocks')
const { dispatchOutbox } = require('../outboxWorker')
const router = express.Router()
const route = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next)
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
router.get('/slot-blocks', requireApproved, route(async (req, res) => {
  res.json({ blocks: await listBlocks(req.query.week) })
}))
router.post('/admin/slot-blocks', sameOrigin, requireAdmin, route(async (req, res) => {
  const result = await createBlocks({ actorId: req.actor.id, slotDate: req.body?.slot_date,
    slotTimes: req.body?.slot_times, label: req.body?.label })
  await dispatchOutbox({ limit: 8 }).catch(error => console.error('Immediate outbox dispatch failed:', error))
  res.status(201).json(result)
}))
router.post('/admin/slot-blocks/:id/remove', sameOrigin, requireAdmin, route(async (req, res) => {
  const result = await removeBlock({ actorId: req.actor.id, blockId: req.params.id })
  await dispatchOutbox({ limit: 8 }).catch(error => console.error('Immediate outbox dispatch failed:', error))
  res.json(result)
}))
router.use((error, req, res, next) => {
  if (error instanceof BlockError) return res.status(error.status).json({ error: error.message })
  next(error)
})
module.exports = router
