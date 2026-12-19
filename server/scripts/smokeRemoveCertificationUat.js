require('dotenv').config({ quiet: true })
const assert = require('node:assert/strict')
const { pool } = require('../db')
const { removeCertification } = require('./removeCertificationUat')
const { checkSchema } = require('./checkSchema')
const { requireUatEnvironment } = require('./uatGuard')

async function run() {
  requireUatEnvironment()
  if (process.env.CI !== 'true') throw new Error('Certification migration smoke is CI-only.')
  try {
    await pool.query('ALTER TABLE users ADD COLUMN is_mr_certified BOOLEAN NOT NULL DEFAULT FALSE')
    await pool.query(`INSERT INTO users (telegram_user_id, display_name, status)
      VALUES (900000099, 'Legacy approved member', 'approved')`)
    assert.equal((await removeCertification()).removed, true)
    assert.equal((await removeCertification()).removed, false)
    await checkSchema()
    const member = await pool.query(
      'SELECT status FROM users WHERE telegram_user_id = 900000099')
    assert.equal(member.rows[0].status, 'approved')
    console.log('Legacy certification column removed; approved account preserved.')
  } finally { await pool.end() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
