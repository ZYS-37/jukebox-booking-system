const DAY = 24 * 60 * 60 * 1000
const SLOT_TIMES = Object.freeze(['07:00', '09:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00'])

function dateOnly(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date
}

function addDays(dateString, days) {
  const date = parseDate(dateString)
  if (!date) return null
  return new Date(date.getTime() + days * DAY).toISOString().slice(0, 10)
}

function mondayOf(dateString) {
  const date = parseDate(dateString)
  if (!date) return null
  return addDays(dateString, -((date.getUTCDay() + 6) % 7))
}

function isMonday(dateString) {
  const date = parseDate(dateString)
  return Boolean(date && date.getUTCDay() === 1)
}

function deadlineFor(week) {
  if (!isMonday(week)) return null
  return new Date(Date.parse(`${week}T00:00:00+08:00`) - 4 * DAY + 12 * 60 * 60 * 1000)
}

function weekStartFor(week) {
  if (!isMonday(week)) return null
  return new Date(`${week}T00:00:00+08:00`)
}

module.exports = { DAY, SLOT_TIMES, dateOnly, parseDate, addDays, mondayOf, isMonday, deadlineFor, weekStartFor }
