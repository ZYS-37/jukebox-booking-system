function requireUatEnvironment() {
  if (process.env.APP_ENV !== 'uat' || !process.env.DATABASE_URL) {
    throw new Error('Set APP_ENV=uat and DATABASE_URL for UAT setup scripts.')
  }
}

function parseTelegramId(value, name) {
  if (!/^[1-9][0-9]*$/.test(String(value || ''))) {
    throw new Error(`${name} must be a positive decimal Telegram user ID.`)
  }
  const id = BigInt(value)
  if (id > (2n ** 52n - 1n)) {
    throw new Error(`${name} exceeds Telegram's supported user ID range.`)
  }
  return String(id)
}

module.exports = { requireUatEnvironment, parseTelegramId }
