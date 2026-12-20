const crypto = require('crypto')
const { pool, withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')
const { SLOT_TIMES, addDays, mondayOf, isMonday, deadlineFor, weekStartFor } = require('./dates')
const { lockSlot } = require('../booking/slotLock')
const { bookingSync } = require('../calendar/outbox')

class BiddingError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}

const VALUES = {
  standard: [3, 2, 1], cbtr: [4, 3, 2], low_priority: [2, 1, 0]
}
function bidValue(rank, bandType) { return VALUES[bandType]?.[rank - 1] }
function bandFields({ name, bandType, leaderUserId }) {
  const cleanName = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : ''
  if (cleanName.length < 2 || cleanName.length > 80 || !Object.hasOwn(VALUES, bandType) ||
      !/^[1-9]\d*$/.test(String(leaderUserId))) {
    throw new BiddingError('Enter a band name, type, and approved leader.')
  }
  return { cleanName }
}

async function requireAdmin(client, actorId) {
  const result = await client.query(
    `SELECT id FROM users WHERE id = $1 AND role = 'admin' AND status = 'approved' FOR UPDATE`, [actorId]
  )
  if (!result.rows[0]) throw new BiddingError('Approved admin access required.', 403)
}

function requireWeek(week) {
  if (!isMonday(week)) throw new BiddingError('Choose a valid Monday in YYYY-MM-DD format.')
  return week
}

async function listWeeks() {
  const result = await pool.query(
    `SELECT w.target_week_monday::text AS week, w.mode, w.phase,
            bw.status AS window_status, bw.opened_at, bw.closed_at
     FROM booking_weeks w LEFT JOIN bidding_windows bw
       ON bw.target_week_monday = w.target_week_monday
     ORDER BY w.target_week_monday DESC LIMIT 30`
  )
  return result.rows.map(row => ({
    ...row, deadline: deadlineFor(row.week).toISOString(),
    bidding_open: row.mode === 'normal' && row.phase === 'band_bidding' &&
      row.window_status === 'open' && Date.now() < deadlineFor(row.week).getTime()
  }))
}

async function openWindow(week, actorId) {
  requireWeek(week)
  if (Date.now() >= deadlineFor(week).getTime()) throw new BiddingError('The Thursday noon bidding deadline has passed.', 409)
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const existing = await client.query(
      `SELECT mode, phase FROM booking_weeks WHERE target_week_monday = $1 FOR UPDATE`, [week]
    )
    if (existing.rows[0] && (existing.rows[0].mode !== 'normal' || existing.rows[0].phase === 'individual_open')) {
      throw new BiddingError('This week cannot be opened for band bidding.', 409)
    }
    const finalized = await client.query(
      `SELECT id FROM allocation_runs WHERE target_week_monday = $1 AND status = 'finalized'`, [week]
    )
    if (finalized.rows[0]) throw new BiddingError('This week has already been finalized.', 409)
    await client.query(
      `UPDATE allocation_runs SET status = 'superseded'
       WHERE target_week_monday = $1 AND status = 'draft'`, [week]
    )
    await client.query(
      `INSERT INTO booking_weeks (target_week_monday, mode, phase)
       VALUES ($1, 'normal', 'band_bidding')
       ON CONFLICT (target_week_monday) DO UPDATE
         SET phase = 'band_bidding', updated_at = NOW()`, [week]
    )
    await client.query(
      `INSERT INTO bidding_windows (target_week_monday, status, opened_at, closed_at)
       VALUES ($1, 'open', NOW(), NULL)
       ON CONFLICT (target_week_monday) DO UPDATE
         SET status = 'open', opened_at = NOW(), closed_at = NULL`, [week]
    )
    await appendOutboxEvent(client, {
      type: 'week.bidding_opened', aggregateId: week,
      deduplicationKey: `bidding-opened:${week}:${crypto.randomUUID()}`,
      payload: { week, actorUserId: actorId }
    })
    return { week, status: 'open', deadline: deadlineFor(week).toISOString() }
  })
}

async function closeWindow(week, actorId) {
  requireWeek(week)
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const state = await client.query(
      `SELECT w.mode, w.phase, bw.id, bw.status FROM booking_weeks w
       JOIN bidding_windows bw ON bw.target_week_monday = w.target_week_monday
       WHERE w.target_week_monday = $1 FOR UPDATE OF w, bw`, [week]
    )
    if (!state.rows[0]) throw new BiddingError('Bidding window not found.', 404)
    if (state.rows[0].mode !== 'normal' || state.rows[0].phase !== 'band_bidding') {
      throw new BiddingError('This week is not in band bidding.', 409)
    }
    await client.query(
      `UPDATE bidding_windows SET status = 'closed', closed_at = COALESCE(closed_at, NOW())
       WHERE id = $1`, [state.rows[0].id]
    )
    if (state.rows[0].status !== 'closed') {
      await appendOutboxEvent(client, {
        type: 'week.bidding_closed', aggregateId: week,
        deduplicationKey: `bidding-closed:${week}:${crypto.randomUUID()}`,
        payload: { week, actorUserId: actorId }
      })
    }
    return { week, status: 'closed' }
  })
}

async function createBand({ name, bandType, leaderUserId, actorId }) {
  const { cleanName } = bandFields({ name, bandType, leaderUserId })
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const leader = await client.query(
      `SELECT id FROM users WHERE id = $1 AND status = 'approved' FOR UPDATE`, [leaderUserId]
    )
    if (!leader.rows[0]) throw new BiddingError('Leader must have an approved account.', 409)
    let band
    try {
      band = await client.query(
        `INSERT INTO bands (name, band_type, leader_user_id) VALUES ($1, $2, $3)
         RETURNING id, name, band_type, leader_user_id`, [cleanName, bandType, leaderUserId]
      )
    } catch (error) {
      if (error.code === '23505') throw new BiddingError('A band with that name already exists.', 409)
      throw error
    }
    await client.query(
      `INSERT INTO band_members (band_id, user_id, member_role) VALUES ($1, $2, 'leader')`,
      [band.rows[0].id, leaderUserId]
    )
    return band.rows[0]
  })
}

async function updateBand({ bandId, name, bandType, leaderUserId, actorId }) {
  if (!/^[1-9]\d*$/.test(String(bandId))) throw new BiddingError('Invalid band ID.')
  const { cleanName } = bandFields({ name, bandType, leaderUserId })
  return withTransaction(async client => {
    await requireAdmin(client, actorId)
    const bidWeeks = await client.query(
      'SELECT DISTINCT target_week_monday::text AS week FROM bids WHERE band_id = $1 ' +
        'ORDER BY week', [bandId]
    )
    for (const row of bidWeeks.rows) {
      await client.query(
        'SELECT id FROM booking_weeks WHERE target_week_monday = $1 FOR UPDATE', [row.week]
      )
    }
    const current = await client.query(
      'SELECT id, name, band_type, leader_user_id FROM bands WHERE id = $1 AND is_active = TRUE FOR UPDATE', [bandId]
    )
    const band = current.rows[0]
    if (!band) throw new BiddingError('Active band not found.', 404)
    const leader = await client.query(
      "SELECT id FROM users WHERE id = $1 AND status = 'approved' FOR UPDATE", [leaderUserId]
    )
    if (!leader.rows[0]) throw new BiddingError('Leader must have an approved account.', 409)
    const leaderChanged = String(band.leader_user_id) !== String(leaderUserId)
    if (leaderChanged) {
      const pending = await client.query(
        "SELECT id FROM booking_requests WHERE band_id = $1 AND status = 'pending' " +
          "AND (slot_date + slot_time) AT TIME ZONE 'Asia/Singapore' > NOW() LIMIT 1", [bandId]
      )
      if (pending.rows[0]) throw new BiddingError('Resolve pending band requests before changing the leader.', 409)
    }
    let updated
    try {
      updated = await client.query(
        'UPDATE bands SET name = $2, band_type = $3, leader_user_id = $4 ' +
          'WHERE id = $1 RETURNING id, name, band_type, leader_user_id',
        [bandId, cleanName, bandType, leaderUserId]
      )
    } catch (error) {
      if (error.code === '23505') throw new BiddingError('A band with that name already exists.', 409)
      throw error
    }
    if (leaderChanged) {
      await client.query(
        "UPDATE band_members SET member_role = 'member' WHERE band_id = $1 AND member_role = 'leader'",
        [bandId]
      )
      await client.query(
        "INSERT INTO band_members (band_id, user_id, member_role) VALUES ($1, $2, 'leader') " +
          "ON CONFLICT (band_id, user_id) DO UPDATE SET member_role = 'leader'",
        [bandId, leaderUserId]
      )
    }
    if (band.band_type !== bandType || band.name !== cleanName || leaderChanged) {
      await client.query(
        "UPDATE allocation_runs SET status = 'superseded' WHERE status = 'draft' " +
          'AND target_week_monday IN (SELECT target_week_monday FROM bids WHERE band_id = $1)', [bandId]
      )
    }
    if (band.band_type !== bandType) {
      await client.query(
        'UPDATE bids SET bid_value = CASE preference_rank WHEN 1 THEN $2::integer ' +
          'WHEN 2 THEN $3::integer ELSE $4::integer END ' +
          'WHERE band_id = $1 AND NOT EXISTS (SELECT 1 FROM allocation_runs a ' +
          "WHERE a.target_week_monday = bids.target_week_monday AND a.status = 'finalized')",
        [bandId, ...VALUES[bandType]]
      )
    }
    if (band.name !== cleanName) {
      const bookings = await client.query(
        "SELECT id FROM bookings WHERE band_id = $1 AND status = 'confirmed' " +
          "AND slot_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date ORDER BY id", [bandId]
      )
      for (const booking of bookings.rows) {
        await bookingSync(client, booking.id, 'band-name:' + crypto.randomUUID())
      }
    }
    return updated.rows[0]
  })
}

async function listBands(actorId, admin = false) {
  const result = await pool.query(
    `SELECT b.id, b.name, b.band_type, b.leader_user_id, u.display_name AS leader_name
     FROM bands b JOIN users u ON u.id = b.leader_user_id
     WHERE b.is_active = TRUE AND ($1::boolean OR b.leader_user_id = $2)
     ORDER BY b.name`, [admin, actorId]
  )
  return result.rows
}

function validateChoices(week, choices) {
  requireWeek(week)
  if (!Array.isArray(choices) || choices.length !== 3) {
    throw new BiddingError('Submit exactly three ranked slots.')
  }
  const seen = new Set()
  const normalized = choices.map((choice, index) => {
    const date = choice?.slot_date
    const time = choice?.slot_time
    if (mondayOf(date) !== week || !SLOT_TIMES.includes(time)) {
      throw new BiddingError('Every choice must be a valid slot in the target week.')
    }
    const key = `${date}:${time}`
    if (seen.has(key)) throw new BiddingError('Choose three distinct slots.')
    seen.add(key)
    return { date, time, rank: index + 1 }
  })
  return normalized
}

async function submitBids({ week, bandId, actorId, choices }) {
  const slots = validateChoices(week, choices)
  if (!/^[1-9]\d*$/.test(String(bandId))) throw new BiddingError('Invalid band ID.')
  return withTransaction(async client => {
    const window = await client.query(
      `SELECT w.mode, w.phase, bw.status FROM booking_weeks w
       JOIN bidding_windows bw ON bw.target_week_monday = w.target_week_monday
       WHERE w.target_week_monday = $1 FOR UPDATE OF w, bw`, [week]
    )
    if (!window.rows[0] || window.rows[0].mode !== 'normal' ||
        window.rows[0].phase !== 'band_bidding' || window.rows[0].status !== 'open' ||
        Date.now() >= deadlineFor(week).getTime()) {
      throw new BiddingError('Bidding is closed for this week.', 409)
    }
    const band = await client.query(
      `SELECT b.id, b.band_type FROM bands b JOIN users u ON u.id = b.leader_user_id
       WHERE b.id = $1 AND b.leader_user_id = $2 AND b.is_active = TRUE
         AND u.status = 'approved' FOR UPDATE OF b`, [bandId, actorId]
    )
    if (!band.rows[0]) throw new BiddingError('Only the current approved band leader may bid.', 403)
    const run = await client.query(
      `SELECT id FROM allocation_runs WHERE target_week_monday = $1 AND status = 'finalized'`, [week]
    )
    if (run.rows[0]) throw new BiddingError('This week is already finalized.', 409)
    await client.query('DELETE FROM bids WHERE band_id = $1 AND target_week_monday = $2', [bandId, week])
    for (const slot of slots) {
      await lockSlot(client, slot.date, slot.time)
      const blocked = await client.query(`SELECT id FROM slot_blocks WHERE slot_date = $1
        AND slot_time = $2 AND removed_at IS NULL`, [slot.date, slot.time])
      if (blocked.rows[0]) throw new BiddingError(`${slot.date} ${slot.time} is blocked for an event.`, 409)
      await client.query(
        `INSERT INTO bids (band_id, target_week_monday, slot_date, slot_time, preference_rank, bid_value)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [bandId, week, slot.date, slot.time, slot.rank, bidValue(slot.rank, band.rows[0].band_type)]
      )
    }
    await appendOutboxEvent(client, {
      type: 'band.bids_saved', aggregateId: bandId,
      deduplicationKey: `band-bids:${week}:${bandId}:${crypto.randomUUID()}`,
      payload: { week, bandId: Number(bandId), actorUserId: actorId, choices: slots }
    })
    return { week, bandId: Number(bandId), choices: slots }
  })
}

async function listBids({ week, bandId, actorId, admin }) {
  requireWeek(week)
  const band = await pool.query(
    `SELECT id FROM bands WHERE id = $1 AND (leader_user_id = $2 OR $3::boolean)`,
    [bandId, actorId, admin]
  )
  if (!band.rows[0]) throw new BiddingError('Band access denied.', 403)
  const result = await pool.query(
    `SELECT slot_date::text AS slot_date, left(slot_time::text, 5) AS slot_time,
            preference_rank, bid_value FROM bids
     WHERE band_id = $1 AND target_week_monday = $2 ORDER BY preference_rank`, [bandId, week]
  )
  return result.rows
}

async function listBookings(week) {
  requireWeek(week)
  const confirmed = await pool.query(
    `SELECT bk.id, bk.booking_type, bk.band_id, bk.user_id, b.name AS band_name,
            CASE WHEN bk.booking_type = 'band' THEN b.name
                 WHEN u.telegram_username IS NOT NULL AND u.telegram_username <> ''
                   THEN '@' || u.telegram_username
                 ELSE u.display_name END AS booked_for,
            bk.slot_date::text AS slot_date, left(bk.slot_time::text, 5) AS slot_time,
            bk.status FROM bookings bk
            LEFT JOIN bands b ON b.id = bk.band_id
            LEFT JOIN users u ON u.id = bk.user_id
     WHERE bk.slot_date BETWEEN $1::date AND ($1::date + 6) AND bk.status = 'confirmed'
     ORDER BY bk.slot_date, bk.slot_time`, [week]
  )
  const pending = await pool.query(
    `SELECT r.slot_date::text AS slot_date, left(r.slot_time::text, 5) AS slot_time,
            CASE WHEN r.booking_type = 'band' THEN b.name
                 WHEN u.telegram_username IS NOT NULL AND u.telegram_username <> ''
                   THEN '@' || u.telegram_username
                 ELSE u.display_name END AS requester_name
     FROM booking_requests r JOIN users u ON u.id = r.requester_user_id
     LEFT JOIN bands b ON b.id = r.band_id
     WHERE r.status = 'pending'
       AND r.slot_date BETWEEN $1::date AND ($1::date + 6)
       AND (r.slot_date + r.slot_time) AT TIME ZONE 'Asia/Singapore' > NOW()
     ORDER BY r.slot_date, r.slot_time, r.created_at, r.id`, [week]
  )
  const blocks = await pool.query(`SELECT id, slot_date::text AS slot_date,
    left(slot_time::text, 5) AS slot_time, label FROM slot_blocks
    WHERE slot_date BETWEEN $1::date AND $1::date + 6 AND removed_at IS NULL
    ORDER BY slot_date, slot_time`, [week])
  return { bookings: confirmed.rows, pending_requests: pending.rows, blocks: blocks.rows }
}

module.exports = {
  BiddingError, bidValue, requireAdmin, listWeeks, openWindow, closeWindow,
  createBand, updateBand, listBands, validateChoices, submitBids, listBids, listBookings
}
