require('dotenv').config({ quiet: true })
const { pool, withTransaction } = require('../db')
const { requireUatEnvironment } = require('./uatGuard')

async function backfillApprovedCertification() {
  requireUatEnvironment()
  return withTransaction(async client => {
    const changed = await client.query(`UPDATE users SET is_mr_certified = TRUE, updated_at = NOW()
      WHERE status = 'approved' AND is_mr_certified = FALSE RETURNING id`)
    const constraint = await client.query(`SELECT 1 FROM pg_constraint
      WHERE conrelid = 'users'::regclass AND conname = 'users_approved_certified'`)
    if (!constraint.rows[0]) {
      await client.query(`ALTER TABLE users ADD CONSTRAINT users_approved_certified
        CHECK (status <> 'approved' OR is_mr_certified)`)
    }
    return { updated: changed.rowCount, constraintPresent: true }
  })
}

if (require.main === module) {
  backfillApprovedCertification()
    .then(result => console.log(`Approved accounts normalized: ${result.updated}; constraint present.`))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
    .finally(() => pool.end())
}
module.exports = { backfillApprovedCertification }
