const express = require('express')
const { sameOrigin, requireAdmin, requireApproved } = require('../auth/guards')
const { dispatchOutbox } = require('../outboxWorker')
const {
  BiddingError, listWeeks, openWindow, closeWindow, createBand, updateBand,
  listBands, submitBids, listBids, listBookings
} = require('./service')
const { createPreview, getRun, overrideResult, finalizeRun } = require('./allocation')
const { releaseBandBooking } = require('./bookingRelease')
const { BookingError } = require('../booking/service')

const router = express.Router()
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next)
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next() })

router.get('/booking-weeks', requireApproved, asyncRoute(async (req, res) => {
  res.json({ weeks: await listWeeks() })
}))

router.get('/bookings', requireApproved, asyncRoute(async (req, res) => {
  res.json(await listBookings(req.query.week))
}))

router.post('/bookings/:id/release', sameOrigin, requireApproved, asyncRoute(async (req, res) => {
  const result = await releaseBandBooking({
    bookingId: req.params.id, actorId: req.actor.id, reason: req.body?.reason
  })
  await dispatchOutbox({ limit: 8 }).catch(error => console.error('Immediate outbox dispatch failed:', error))
  res.json(result)
}))

router.get('/bands/mine', requireApproved, asyncRoute(async (req, res) => {
  res.json({ bands: await listBands(req.actor.id) })
}))

router.get('/bands/:id/bids/:week', requireApproved, asyncRoute(async (req, res) => {
  res.json({ bids: await listBids({
    week: req.params.week, bandId: req.params.id, actorId: req.actor.id,
    admin: req.actor.role === 'admin'
  }) })
}))

router.put('/bands/:id/bids/:week', sameOrigin, requireApproved, asyncRoute(async (req, res) => {
  res.json(await submitBids({
    week: req.params.week, bandId: req.params.id, actorId: req.actor.id,
    choices: req.body?.choices
  }))
}))

router.get('/admin/bands', requireAdmin, asyncRoute(async (req, res) => {
  res.json({ bands: await listBands(req.actor.id, true) })
}))

router.post('/admin/bands', sameOrigin, requireAdmin, asyncRoute(async (req, res) => {
  res.status(201).json({ band: await createBand({
    name: req.body?.name, bandType: req.body?.band_type,
    leaderUserId: req.body?.leader_user_id, actorId: req.actor.id
  }) })
}))

router.put('/admin/bands/:id', sameOrigin, requireAdmin, asyncRoute(async (req, res) => {
  const band = await updateBand({
    bandId: req.params.id, name: req.body?.name, bandType: req.body?.band_type,
    leaderUserId: req.body?.leader_user_id, actorId: req.actor.id
  })
  await dispatchOutbox({ limit: 8 }).catch(error => console.error('Immediate outbox dispatch failed:', error))
  res.json({ band })
}))

router.post('/admin/bidding-windows/:week/open', sameOrigin, requireAdmin, asyncRoute(async (req, res) => {
  res.json(await openWindow(req.params.week, req.actor.id))
}))

router.post('/admin/bidding-windows/:week/close', sameOrigin, requireAdmin, asyncRoute(async (req, res) => {
  res.json(await closeWindow(req.params.week, req.actor.id))
}))

router.post('/admin/allocation-runs', sameOrigin, requireAdmin, asyncRoute(async (req, res) => {
  res.status(201).json(await createPreview(req.body?.week, req.actor.id))
}))

router.get('/admin/allocation-runs/:id', requireAdmin, asyncRoute(async (req, res) => {
  res.json({ run: await getRun(req.params.id) })
}))

router.put('/admin/allocation-runs/:id/results/:resultId', sameOrigin, requireAdmin, asyncRoute(async (req, res) => {
  res.json(await overrideResult({
    runId: req.params.id, resultId: req.params.resultId,
    finalBandId: req.body?.final_band_id ?? null,
    reason: req.body?.reason, actorId: req.actor.id
  }))
}))

router.post('/admin/allocation-runs/:id/finalize', sameOrigin, requireAdmin, asyncRoute(async (req, res) => {
  const result = await finalizeRun(req.params.id, req.actor.id)
  await dispatchOutbox({ limit: 12 }).catch(error => console.error('Immediate outbox dispatch failed:', error))
  res.json(result)
}))

router.use((error, req, res, next) => {
  if (error instanceof BiddingError || error instanceof BookingError) return res.status(error.status).json({ error: error.message })
  if (error.code === '23505' && error.constraint === 'bookings_one_confirmed_per_slot') {
    return res.status(409).json({ error: 'A selected slot is already booked.' })
  }
  next(error)
})

module.exports = router
