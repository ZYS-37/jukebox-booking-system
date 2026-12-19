const express = require('express')
const { sameOrigin, requireAdmin } = require('../auth/guards')
const { HolidayError, releaseHolidayWeeks, closeHolidayWeek } = require('./service')
const router = express.Router()
const route = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next)
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
router.post('/admin/booking-weeks/holiday-release', sameOrigin, requireAdmin, route(async (req, res) => {
  res.json(await releaseHolidayWeeks({ weeks: req.body?.weeks, actorId: req.actor.id }))
}))
router.post('/admin/booking-weeks/:week/close', sameOrigin, requireAdmin, route(async (req, res) => {
  res.json(await closeHolidayWeek({ week: req.params.week, actorId: req.actor.id }))
}))
router.use((error, req, res, next) => {
  if (error instanceof HolidayError) return res.status(error.status).json({ error: error.message })
  next(error)
})
module.exports = router
