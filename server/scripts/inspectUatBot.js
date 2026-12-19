require('dotenv').config()
const { requireUatEnvironment } = require('./uatGuard')

async function botRequest(token, method) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    signal: AbortSignal.timeout(10000)
  })
  const body = await response.json()
  if (!response.ok || !body.ok) {
    const detail = String(body.description || 'Telegram request failed').replaceAll(token, '[redacted]')
    throw new Error(detail)
  }
  return body.result
}

async function inspectUatBot() {
  requireUatEnvironment()
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) throw new Error('Set TELEGRAM_BOT_TOKEN in server/.env first.')

  const bot = await botRequest(token, 'getMe')
  const updates = await botRequest(token, 'getUpdates?limit=20&timeout=0')
  const starters = updates
    .filter(update => update.message?.chat?.type === 'private' &&
      update.message?.text?.startsWith('/start'))
    .map(update => ({
      telegram_user_id: String(update.message.from.id),
      private_chat_id: String(update.message.chat.id),
      username: update.message.from.username || null
    }))
  return { bot_username: bot.username, starters }
}

if (require.main === module) {
  inspectUatBot()
    .then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
}

module.exports = { inspectUatBot }
