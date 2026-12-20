const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function weekday(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return ''
  return weekdays[new Date(date + 'T00:00:00Z').getUTCDay()] || ''
}

export function labelledDate(date) {
  const day = weekday(date)
  return day ? day + ' ' + date : date
}
