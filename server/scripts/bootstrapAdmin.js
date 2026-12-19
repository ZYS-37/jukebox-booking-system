require('dotenv').config()
const { pool } = require('../db')
const { requireUatEnvironment, parseTelegramId } = require('./uatGuard')

async function bootstrapAdmin() {
  requireUatEnvironment()
  const telegramId = parseTelegramId(
    process.env.UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID,
    'UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID'
  )
  const privateChatId = process.env.UAT_BOOTSTRAP_ADMIN_PRIVATE_CHAT_ID
    ? parseTelegramId(process.env.UAT_BOOTSTRAP_ADMIN_PRIVATE_CHAT_ID, 'UAT_BOOTSTRAP_ADMIN_PRIVATE_CHAT_ID')
    : null
  const result = await pool.query(
    `INSERT INTO users (telegram_user_id, telegram_private_chat_id, display_name, role, status, is_mr_certified)
     VALUES ($1, $2, 'UAT Admin', 'admin', 'approved', TRUE)
     ON CONFLICT (telegram_user_id) DO UPDATE
       SET role = 'admin', status = 'approved', is_mr_certified = TRUE,
           telegram_private_chat_id = COALESCE(EXCLUDED.telegram_private_chat_id, users.telegram_private_chat_id),
           updated_at = NOW()
     RETURNING id, status`,
    [telegramId, privateChatId]
  )
  return result.rows[0]
}

if (require.main === module) {
  bootstrapAdmin()
    .then(user => console.log(`UAT admin ready: user ${user.id}, ${user.status}.`))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
    .finally(() => pool.end())
}

module.exports = { bootstrapAdmin }
