require('dotenv').config()
const { pool } = require('../db')
const { requireUatEnvironment } = require('./uatGuard')

async function verifyUatSeed() {
  requireUatEnvironment()
  const week = process.env.UAT_TARGET_WEEK_MONDAY
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week || '')) {
    throw new Error('Set UAT_TARGET_WEEK_MONDAY before checking the UAT seed.')
  }

  const result = await pool.query(
    `SELECT
       (SELECT COUNT(*)::int FROM users WHERE display_name IN
         ('UAT Leader 1', 'UAT Leader 2', 'UAT Resident 1', 'UAT Resident 2', 'UAT Uncertified')) AS testers,
       (SELECT COUNT(*)::int FROM bands WHERE name IN ('UAT Band 1', 'UAT Band 2')) AS bands,
       (SELECT COUNT(*)::int FROM booking_weeks WHERE target_week_monday = $1) AS weeks,
       (SELECT COUNT(*)::int FROM bidding_windows WHERE target_week_monday = $1) AS windows`,
    [week]
  )
  const counts = result.rows[0]
  if (counts.testers !== 5 || counts.bands !== 2 || counts.weeks !== 1 || counts.windows !== 1) {
    throw new Error(`Unexpected UAT seed counts: ${JSON.stringify(counts)}`)
  }
  return counts
}

if (require.main === module) {
  verifyUatSeed()
    .then(counts => console.log(`UAT seed verified: ${counts.testers} testers, ${counts.bands} bands, ${counts.weeks} week.`))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
    .finally(() => pool.end())
}

module.exports = { verifyUatSeed }
