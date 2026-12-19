const crypto = require('crypto')
const { pool, withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')
const { addDays, deadlineFor, isMonday, weekStartFor } = require('./dates')
const { BiddingError, requireAdmin, bidValue } = require('./service')
const { lockSlot } = require('../booking/slotLock')
const { bookingSync } = require('../calendar/outbox')
const MAX_BAND_SLOTS = 1

function slotKey(bid) { return `${bid.slot_date}:${bid.slot_time}` }
function draw(seed, key, bidId) {
  return crypto.createHash('sha256').update(`${seed}:${key}:${bidId}`).digest('hex')
}

function calculateAllocation(bids, seed, occupied = []) {
  const occupiedSet = new Set(occupied)
  const groups = new Map()
  for (const bid of bids) {
    const key = slotKey(bid)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(bid)
  }
  const slots = [...groups.entries()].sort(([keyA, a], [keyB, b]) => {
    const demandA = a.reduce((sum, bid) => sum + bid.score, 0)
    const demandB = b.reduce((sum, bid) => sum + bid.score, 0)
    return demandB - demandA || keyA.localeCompare(keyB)
  })
  const wins = new Map()
  const results = []
  for (const [key, group] of slots) {
    const candidates = [...group].sort((a, b) =>
      b.score - a.score || a.rank - b.rank ||
      draw(seed, key, a.id).localeCompare(draw(seed, key, b.id)))
    let winner = null
    if (!occupiedSet.has(key)) {
      winner = candidates.find(candidate => (wins.get(candidate.band_id) || 0) < MAX_BAND_SLOTS) || null
      if (winner) wins.set(winner.band_id, (wins.get(winner.band_id) || 0) + 1)
    }
    const annotated = candidates.map(candidate => {
      let reason
      if (occupiedSet.has(key)) reason = 'slot_already_booked'
      else if (winner?.id === candidate.id) reason = 'winner'
      else if ((wins.get(candidate.band_id) || 0) >= MAX_BAND_SLOTS) reason = 'band_weekly_cap'
      else if (!winner) reason = 'no_eligible_band'
      else if (candidate.score < winner.score) reason = 'lower_score'
      else if (candidate.rank > winner.rank) reason = 'lower_preference'
      else reason = 'random_tie'
      return { ...candidate, reason }
    })
    const date = key.slice(0, 10)
    const time = key.slice(11)
    results.push({
      slot_date: date, slot_time: time,
      suggested_band_id: winner?.band_id ?? null,
      final_band_id: winner?.band_id ?? null,
      explanation: {
        demand: group.reduce((sum, bid) => sum + bid.score, 0),
        is_tie: Boolean(winner && group.some(bid => bid.id !== winner.id &&
          bid.score === winner.score && bid.rank === winner.rank)),
        candidates: annotated
      }
    })
  }
  return results
}

async function createPreview(week, actorId) {
  if (!isMonday(week)) throw new BiddingError('Choose a valid Monday.')
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const state = await client.query(
      `SELECT w.mode, w.phase, bw.id AS window_id, bw.status AS window_status
       FROM booking_weeks w JOIN bidding_windows bw
         ON bw.target_week_monday = w.target_week_monday
       WHERE w.target_week_monday = $1 FOR UPDATE OF w, bw`, [week]
    )
    if (!state.rows[0] || state.rows[0].mode !== 'normal' || state.rows[0].phase !== 'band_bidding') {
      throw new BiddingError('Week is not ready for normal allocation.', 409)
    }
    if (state.rows[0].window_status === 'open' && Date.now() < deadlineFor(week).getTime()) {
      throw new BiddingError('Close bidding before generating an allocation preview.', 409)
    }
    if (state.rows[0].window_status === 'open') {
      await client.query(
        `UPDATE bidding_windows SET status = 'closed', closed_at = NOW() WHERE id = $1`,
        [state.rows[0].window_id]
      )
    }
    const final = await client.query(
      `SELECT id FROM allocation_runs WHERE target_week_monday = $1 AND status = 'finalized'`, [week]
    )
    if (final.rows[0]) throw new BiddingError('This week is already finalized.', 409)
    const bids = await client.query(
      `SELECT bid.id::text AS id, bid.band_id, b.name AS band_name, b.band_type,
              bid.slot_date::text AS slot_date, left(bid.slot_time::text, 5) AS slot_time,
              bid.preference_rank AS rank
       FROM bids bid JOIN bands b ON b.id = bid.band_id
       JOIN users u ON u.id = b.leader_user_id
       WHERE bid.target_week_monday = $1 AND b.is_active = TRUE AND u.status = 'approved'
       ORDER BY bid.id`, [week]
    )
    const snapshot = bids.rows.map(row => ({
      ...row, score: bidValue(row.rank, row.band_type)
    }))
    const occupied = await client.query(
      `SELECT slot_date::text AS slot_date, left(slot_time::text, 5) AS slot_time
       FROM bookings WHERE slot_date BETWEEN $1::date AND ($1::date + 6)
         AND status = 'confirmed'`, [week]
    )
    const blocked = await client.query(`SELECT slot_date::text AS slot_date,
      left(slot_time::text, 5) AS slot_time FROM slot_blocks
      WHERE slot_date BETWEEN $1::date AND $1::date + 6 AND removed_at IS NULL`, [week])
    const seed = crypto.randomBytes(16).toString('hex')
    const results = calculateAllocation(snapshot, seed,
      [...occupied.rows, ...blocked.rows].map(slotKey))
    await client.query(
      `UPDATE allocation_runs SET status = 'superseded'
       WHERE target_week_monday = $1 AND status = 'draft'`, [week]
    )
    const run = await client.query(
      `INSERT INTO allocation_runs (target_week_monday, bid_snapshot, random_seed, created_by)
       VALUES ($1, $2::jsonb, $3, $4) RETURNING id`,
      [week, JSON.stringify(snapshot), seed, actorId]
    )
    for (const result of results) {
      await client.query(
        `INSERT INTO allocation_results
         (allocation_run_id, slot_date, slot_time, suggested_band_id, final_band_id, explanation)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [run.rows[0].id, result.slot_date, result.slot_time, result.suggested_band_id,
          result.final_band_id, JSON.stringify(result.explanation)]
      )
    }
    return { runId: String(run.rows[0].id), week, seed, results }
  })
}

async function getRun(runId) {
  if (!/^[1-9]\d*$/.test(String(runId))) throw new BiddingError('Invalid allocation run ID.')
  const run = await pool.query(
    `SELECT id, target_week_monday::text AS week, status, bid_snapshot, random_seed,
            created_by, created_at, finalized_at
     FROM allocation_runs WHERE id = $1`, [runId]
  )
  if (!run.rows[0]) throw new BiddingError('Allocation run not found.', 404)
  const results = await pool.query(
    `SELECT r.id, r.slot_date::text AS slot_date, left(r.slot_time::text, 5) AS slot_time,
            r.suggested_band_id, r.final_band_id, r.explanation, r.override_by, r.override_reason,
            suggested.name AS suggested_band_name, final.name AS final_band_name
     FROM allocation_results r LEFT JOIN bands suggested ON suggested.id = r.suggested_band_id
     LEFT JOIN bands final ON final.id = r.final_band_id
     WHERE r.allocation_run_id = $1 ORDER BY r.slot_date, r.slot_time`, [runId]
  )
  return { ...run.rows[0], id: String(run.rows[0].id), results: results.rows.map(row => ({ ...row, id: String(row.id) })) }
}

async function overrideResult({ runId, resultId, finalBandId, reason, actorId }) {
  if (!/^[1-9]\d*$/.test(String(runId)) || !/^[1-9]\d*$/.test(String(resultId)) ||
      (finalBandId !== null && !/^[1-9]\d*$/.test(String(finalBandId)))) {
    throw new BiddingError('Invalid allocation override.')
  }
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const run = await client.query(
      `SELECT id, status FROM allocation_runs WHERE id = $1 FOR UPDATE`, [runId]
    )
    if (!run.rows[0]) throw new BiddingError('Allocation run not found.', 404)
    if (run.rows[0].status !== 'draft') throw new BiddingError('Only a draft run can be changed.', 409)
    const result = await client.query(
      `SELECT id, suggested_band_id, final_band_id, explanation
       FROM allocation_results WHERE id = $1 AND allocation_run_id = $2 FOR UPDATE`,
      [resultId, runId]
    )
    if (!result.rows[0]) throw new BiddingError('Allocation result not found.', 404)
    const item = result.rows[0]
    if (finalBandId !== null && !item.explanation.candidates.some(c => String(c.band_id) === String(finalBandId))) {
      throw new BiddingError('Override must choose a band that bid for this slot.', 409)
    }
    const changed = String(finalBandId) !== String(item.suggested_band_id)
    const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : ''
    if (changed && cleanReason.length < 5) throw new BiddingError('Enter an override reason of at least five characters.')
    if (finalBandId !== null) {
      const count = await client.query(
        `SELECT COUNT(*)::int AS total FROM allocation_results
         WHERE allocation_run_id = $1 AND id <> $2 AND final_band_id = $3`,
        [runId, resultId, finalBandId]
      )
      if (count.rows[0].total >= MAX_BAND_SLOTS) throw new BiddingError('A band may receive at most one allocated slot per week.', 409)
    }
    await client.query(
      `UPDATE allocation_results SET final_band_id = $1, override_by = $2, override_reason = $3
       WHERE id = $4`, [finalBandId, changed ? actorId : null, changed ? cleanReason : null, resultId]
    )
    return { resultId: String(resultId), finalBandId: finalBandId === null ? null : Number(finalBandId) }
  })
}

async function finalizeRun(runId, actorId) {
  if (!/^[1-9]\d*$/.test(String(runId))) throw new BiddingError('Invalid allocation run ID.')
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const run = await client.query(
      `SELECT id, target_week_monday::text AS week, status
       FROM allocation_runs WHERE id = $1 FOR UPDATE`, [runId]
    )
    if (!run.rows[0]) throw new BiddingError('Allocation run not found.', 404)
    const { week } = run.rows[0]
    if (run.rows[0].status !== 'draft') throw new BiddingError('Only a draft run can be finalized.', 409)
    if (Date.now() >= weekStartFor(week).getTime()) {
      throw new BiddingError('Allocation must be finalized before the target week starts.', 409)
    }
    const state = await client.query(
      `SELECT w.mode, w.phase, bw.status AS window_status, bw.id AS window_id
       FROM booking_weeks w JOIN bidding_windows bw ON bw.target_week_monday = w.target_week_monday
       WHERE w.target_week_monday = $1 FOR UPDATE OF w, bw`, [week]
    )
    if (!state.rows[0] || state.rows[0].mode !== 'normal' || state.rows[0].phase !== 'band_bidding' ||
        (state.rows[0].window_status === 'open' && Date.now() < deadlineFor(week).getTime())) {
      throw new BiddingError('Close bidding before finalization.', 409)
    }
    const results = await client.query(
      `SELECT id, slot_date::text AS slot_date, left(slot_time::text, 5) AS slot_time,
              final_band_id, explanation FROM allocation_results
       WHERE allocation_run_id = $1 ORDER BY slot_date, slot_time FOR UPDATE`, [runId]
    )
    const wins = new Map()
    for (const result of results.rows) {
      if (result.final_band_id === null) continue
      if (!result.explanation.candidates.some(candidate => candidate.band_id === result.final_band_id)) {
        throw new BiddingError('An override no longer matches a bidder.', 409)
      }
      const count = (wins.get(result.final_band_id) || 0) + 1
      if (count > MAX_BAND_SLOTS) throw new BiddingError('A band exceeds the one-slot weekly allocation cap.', 409)
      wins.set(result.final_band_id, count)
    }
    if (wins.size) {
      const eligible = await client.query(
        `SELECT b.id FROM bands b JOIN users u ON u.id = b.leader_user_id
         WHERE b.id = ANY($1::int[]) AND b.is_active = TRUE AND u.status = 'approved'`,
        [[...wins.keys()]]
      )
      if (eligible.rows.length !== wins.size) throw new BiddingError('A winning band or leader is no longer eligible.', 409)
    }
    const nextWeek = addDays(week, 7)
    const nextState = await client.query(
      `SELECT mode, phase FROM booking_weeks WHERE target_week_monday = $1 FOR UPDATE`, [nextWeek]
    )
    if (nextState.rows[0] && (nextState.rows[0].mode !== 'normal' || nextState.rows[0].phase !== 'band_bidding')) {
      throw new BiddingError('Next week cannot open for band bidding.', 409)
    }
    let bookings = 0
    for (const result of results.rows) {
      if (result.final_band_id === null) continue
      await lockSlot(client, result.slot_date, result.slot_time)
      const blocked = await client.query(`SELECT id FROM slot_blocks WHERE slot_date = $1
        AND slot_time = $2 AND removed_at IS NULL`, [result.slot_date, result.slot_time])
      if (blocked.rows[0]) throw new BiddingError('An allocated slot is blocked for an event. Refresh the preview.', 409)
      const booking = await client.query(
        `INSERT INTO bookings (booking_type, band_id, slot_date, slot_time, status, allocation_run_id)
         VALUES ('band', $1, $2, $3, 'confirmed', $4) RETURNING id`,
        [result.final_band_id, result.slot_date, result.slot_time, runId]
      )
      await client.query(
        `INSERT INTO booking_events (booking_id, actor_user_id, event_type)
         VALUES ($1, $2, 'confirmed')`, [booking.rows[0].id, actorId]
      )
      await appendOutboxEvent(client, {
        type: 'booking.confirmed', aggregateId: booking.rows[0].id,
        deduplicationKey: `booking-confirmed:${booking.rows[0].id}`,
        payload: { bookingId: String(booking.rows[0].id), bandId: result.final_band_id,
          slotDate: result.slot_date, slotTime: result.slot_time }
      })
      await bookingSync(client, booking.rows[0].id, 'confirmed')
      bookings++
    }
    await client.query(
      `UPDATE bidding_windows SET status = 'closed', closed_at = COALESCE(closed_at, NOW())
       WHERE id = $1`, [state.rows[0].window_id]
    )
    await client.query(
      `UPDATE booking_weeks SET phase = 'individual_open', updated_at = NOW()
       WHERE target_week_monday = $1`, [week]
    )
    await client.query(
      `INSERT INTO booking_weeks (target_week_monday, mode, phase)
       VALUES ($1, 'normal', 'band_bidding') ON CONFLICT (target_week_monday) DO NOTHING`, [nextWeek]
    )
    await client.query(
      `INSERT INTO bidding_windows (target_week_monday, status, opened_at, closed_at)
       VALUES ($1, 'open', NOW(), NULL)
       ON CONFLICT (target_week_monday) DO UPDATE
         SET status = 'open', opened_at = NOW(), closed_at = NULL`, [nextWeek]
    )
    await client.query(
      `UPDATE allocation_runs SET status = 'finalized', finalized_at = NOW() WHERE id = $1`, [runId]
    )
    await appendOutboxEvent(client, {
      type: 'week.handoff', aggregateId: week, deduplicationKey: `week-handoff:${week}`,
      payload: { week, nextWeek, runId: String(runId), actorUserId: actorId }
    })
    return { runId: String(runId), week, nextWeek, confirmedBookings: bookings }
  })
}

module.exports = { calculateAllocation, createPreview, getRun, overrideResult, finalizeRun }
