const express = require('express')
const { sameOrigin, requireApproved, requireAdmin } = require('../auth/guards')
const { dispatchOutbox } = require('../outboxWorker')
const { BookingError, submitIndividual, submitHolidayBand, listMine, listPending, withdraw, decide, changeBooking } = require('./service')
const router = express.Router()
const route = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next)
const dispatch = () => dispatchOutbox({ limit: 8 }).catch(error => console.error('Immediate outbox dispatch failed:', error))
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
router.post('/individual-booking-requests', sameOrigin, requireApproved, route(async (req, res) => {
  const result = await submitIndividual({ actorId: req.actor.id, slotDate: req.body?.slot_date, slotTime: req.body?.slot_time })
  await dispatch()
  res.status(201).json(result)
}))
router.post('/holiday-booking-requests', sameOrigin, requireApproved, route(async (req, res) => {
  const result = await submitHolidayBand({ actorId: req.actor.id, bandId: req.body?.band_id,
    slotDate: req.body?.slot_date, slotTime: req.body?.slot_time })
  await dispatch()
  res.status(201).json(result)
}))
router.get('/booking-requests/mine', requireApproved, route(async (req, res) => {
  res.json({ requests: await listMine(req.actor.id, req.query.week) })
}))
router.post('/booking-requests/:id/withdraw', sameOrigin, requireApproved, route(async (req, res) => {
  const result = await withdraw({ requestId: req.params.id, actorId: req.actor.id })
  await dispatch()
  res.json(result)
}))
router.get('/admin/booking-requests', requireAdmin, route(async (req, res) => {
  res.json({ requests: await listPending(req.query.week) })
}))
router.post('/admin/booking-requests/:id/decision', sameOrigin, requireAdmin, route(async (req, res) => {
  const result = await decide({ requestId: req.params.id, actorId: req.actor.id,
    action: req.body?.action, reason: req.body?.reason })
  await dispatch()
  res.json(result)
}))
router.post('/bookings/:id/cancel', sameOrigin, requireApproved, route(async (req, res) => {
  const result = await changeBooking({ bookingId: req.params.id, actorId: req.actor.id,
    action: 'cancel', reason: req.body?.reason })
  await dispatch()
  res.json(result)
}))
router.use((error, req, res, next) => {
  if (error instanceof BookingError) return res.status(error.status).json({ error: error.message })
  if (error.code === '23505' && error.constraint === 'bookings_one_confirmed_per_slot') {
    return res.status(409).json({ error: 'This slot is already booked.' })
  }
  next(error)
})
module.exports = router
