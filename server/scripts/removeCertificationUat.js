require('dotenv').config({ quiet: true })
const { pool, withTransaction } = require('../db')
const { requireUatEnvironment } = require('./uatGuard')

async function removeCertification() {
  requireUatEnvironment()
  return withTransaction(async client => {
    const schema = await client.query(
      'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1')
    if (schema.rows[0]?.version !== 1) throw new Error('Expected UAT schema version 1.')
    const column = await client.query(`SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'users'
        AND column_name = 'is_mr_certified'`)
    if (column.rows[0]) await client.query('ALTER TABLE users DROP COLUMN is_mr_certified')
    return { removed: Boolean(column.rows[0]) }
  })
}

if (require.main === module) {
  removeCertification()
    .then(result => console.log(result.removed
      ? 'Removed legacy certification column.' : 'Certification column is already absent.'))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
    .finally(() => pool.end())
}
module.exports = { removeCertification }
