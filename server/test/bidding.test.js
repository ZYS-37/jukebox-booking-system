const { deadlineFor, mondayOf, weekStartFor } = require('../bidding/dates')
const { bidValue, validateChoices } = require('../bidding/service')
const { calculateAllocation } = require('../bidding/allocation')

test('Singapore week and Thursday noon cutoff are exact', () => {
  expect(mondayOf('2026-12-30')).toBe('2026-12-28')
  expect(deadlineFor('2026-12-28').toISOString()).toBe('2026-12-24T04:00:00.000Z')
  expect(weekStartFor('2026-12-28').toISOString()).toBe('2026-12-27T16:00:00.000Z')
  expect(() => validateChoices('2026-12-28', [
    { slot_date: '2026-12-28', slot_time: '07:00' },
    { slot_date: '2026-12-28', slot_time: '07:00' },
    { slot_date: '2026-12-29', slot_time: '09:00' }
  ])).toThrow('distinct')
  expect(bidValue(3, 'low_priority')).toBe(0)
  expect(bidValue(1, 'cbtr')).toBe(4)
})

test('allocation uses a repeatable tie draw and only one win per band', () => {
  const bids = [
    { id: '1', band_id: 1, band_name: 'A', slot_date: '2026-12-28', slot_time: '07:00', rank: 1, score: 3 },
    { id: '2', band_id: 2, band_name: 'B', slot_date: '2026-12-28', slot_time: '07:00', rank: 1, score: 3 },
    { id: '3', band_id: 1, band_name: 'A', slot_date: '2026-12-28', slot_time: '09:00', rank: 2, score: 2 },
    { id: '4', band_id: 1, band_name: 'A', slot_date: '2026-12-28', slot_time: '11:00', rank: 3, score: 1 },
    { id: '5', band_id: 2, band_name: 'B', slot_date: '2026-12-28', slot_time: '11:00', rank: 2, score: 2 }
  ]
  const first = calculateAllocation(bids, 'recorded-seed')
  expect(calculateAllocation(bids, 'recorded-seed')).toEqual(first)
  expect(first[0].slot_time).toBe('07:00')
  expect(first[0].explanation.is_tie).toBe(true)
  const wins = first.reduce((counts, row) => {
    if (row.final_band_id !== null) counts[row.final_band_id] = (counts[row.final_band_id] || 0) + 1
    return counts
  }, {})
  expect(Object.values(wins).every(count => count <= 1)).toBe(true)
  expect(first.filter(row => row.final_band_id !== null)).toHaveLength(2)
})
