require('dotenv').config()
const { pool, withTransaction } = require('../db')
const { requireUatEnvironment, parseTelegramId } = require('./uatGuard')

function targetWeek() {
  const week = process.env.UAT_TARGET_WEEK_MONDAY || ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) throw new Error('Set UAT_TARGET_WEEK_MONDAY as YYYY-MM-DD.')
  const date = new Date(`${week}T00:00:00Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== week || date.getUTCDay() !== 1) {
    throw new Error('UAT_TARGET_WEEK_MONDAY must be a valid Monday.')
  }
  return week
}

async function seedUat() {
  requireUatEnvironment()
  const week = targetWeek()
  const specs = [
    ['UAT_LEADER_1_TELEGRAM_ID', 'UAT Leader 1', 'band', true],
    ['UAT_LEADER_2_TELEGRAM_ID', 'UAT Leader 2', 'band', true],
    ['UAT_RESIDENT_1_TELEGRAM_ID', 'UAT Resident 1', 'individual', true],
    ['UAT_RESIDENT_2_TELEGRAM_ID', 'UAT Resident 2', 'individual', true],
    ['UAT_UNCERTIFIED_TELEGRAM_ID', 'UAT Uncertified', 'individual', false]
  ]
  const ids = specs.map(([name]) => parseTelegramId(process.env[name], name))
  const adminId = parseTelegramId(process.env.UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID, 'UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID')
  if (new Set([...ids, adminId]).size !== 6) throw new Error('All six UAT Telegram IDs must be distinct.')

  return withTransaction(async client => {
    const users = []
    for (let i = 0; i < specs.length; i++) {
      const [, name, role, certified] = specs[i]
      const result = await client.query(
        `INSERT INTO users (telegram_user_id, display_name, role, status, is_mr_certified)
         VALUES ($1, $2, $3, 'approved', $4)
         ON CONFLICT (telegram_user_id) DO UPDATE
           SET display_name = EXCLUDED.display_name, role = EXCLUDED.role,
               status = 'approved', is_mr_certified = EXCLUDED.is_mr_certified, updated_at = NOW()
         RETURNING id`,
        [ids[i], name, role, certified]
      )
      users.push(result.rows[0].id)
    }
    for (let i = 0; i < 2; i++) {
      const band = await client.query(
        `INSERT INTO bands (name, leader_user_id) VALUES ($1, $2)
         ON CONFLICT (name) DO UPDATE SET leader_user_id = EXCLUDED.leader_user_id
         RETURNING id`,
        [`UAT Band ${i + 1}`, users[i]]
      )
      await client.query(
        `INSERT INTO band_members (band_id, user_id, member_role)
         VALUES ($1, $2, 'leader') ON CONFLICT (band_id, user_id) DO NOTHING`,
        [band.rows[0].id, users[i]]
      )
    }
    await client.query(
      `INSERT INTO booking_weeks (target_week_monday, mode, phase)
       VALUES ($1, 'normal', 'band_bidding') ON CONFLICT (target_week_monday) DO NOTHING`,
      [week]
    )
    await client.query(
      `INSERT INTO bidding_windows (target_week_monday, status, opened_at)
       VALUES ($1, 'open', NOW()) ON CONFLICT (target_week_monday) DO NOTHING`,
      [week]
    )
    return { week, userCount: users.length, bandCount: 2 }
  })
}

if (require.main === module) {
  seedUat()
    .then(result => console.log(`UAT seed ready: ${result.userCount} users, ${result.bandCount} bands, week ${result.week}.`))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
    .finally(() => pool.end())
}

module.exports = { seedUat, targetWeek }
