jest.mock('googleapis', () => ({ google: {
  auth: { JWT: jest.fn() }, calendar: jest.fn()
} }))
jest.mock('../db', () => ({ pool: { query: jest.fn() } }))

const { google } = require('googleapis')
const { pool } = require('../db')
const { syncBooking, syncBlock, eventId } = require('../calendar/sync')

const insert = jest.fn()
const get = jest.fn()
const patchEvent = jest.fn()
const remove = jest.fn()
beforeEach(() => {
  jest.clearAllMocks()
  process.env.ENABLE_GOOGLE_CALENDAR = 'true'
  process.env.GOOGLE_CALENDAR_ID = 'uat@example.com'
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'bot@example.com'
  process.env.GOOGLE_PRIVATE_KEY = 'test-key'
  google.calendar.mockReturnValue({ events: { insert, get, patch: patchEvent, delete: remove } })
})
afterAll(() => {
  delete process.env.ENABLE_GOOGLE_CALENDAR
  delete process.env.GOOGLE_CALENDAR_ID
  delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL
  delete process.env.GOOGLE_PRIVATE_KEY
})

test('confirmed booking uses a repeatable Calendar ID and Singapore slot time', async () => {
  pool.query.mockResolvedValueOnce({ rows: [{ id: '42', status: 'confirmed',
    slot_date: '2027-01-18', slot_time: '09:00', band_name: 'UAT Band' }] })
    .mockResolvedValueOnce({ rows: [] })
  insert.mockResolvedValue({ data: {} })
  await syncBooking('42')
  expect(insert).toHaveBeenCalledWith(expect.objectContaining({
    calendarId: 'uat@example.com', requestBody: expect.objectContaining({
      id: eventId('booking', '42'), summary: 'Practice room: UAT Band',
      start: { dateTime: '2027-01-18T01:00:00.000Z', timeZone: 'Asia/Singapore' },
      end: { dateTime: '2027-01-18T03:00:00.000Z', timeZone: 'Asia/Singapore' }
    })
  }))
  expect(pool.query).toHaveBeenLastCalledWith(expect.stringContaining("calendar_sync_status = 'synced'"),
    ['42', eventId('booking', '42')])
})

test('retry accepts an already inserted event and deletion accepts a missing event', async () => {
  pool.query.mockResolvedValueOnce({ rows: [{ id: '42', status: 'confirmed',
    slot_date: '2027-01-18', slot_time: '09:00', user_name: 'Member' }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ id: '42', status: 'released',
      slot_date: '2027-01-18', slot_time: '09:00' }] })
    .mockResolvedValueOnce({ rows: [] })
  insert.mockRejectedValueOnce({ code: 409 })
  get.mockResolvedValueOnce({ data: { status: 'confirmed' } })
  patchEvent.mockResolvedValueOnce({ data: {} })
  remove.mockRejectedValueOnce({ code: 404 })
  await syncBooking('42')
  await syncBooking('42')
  expect(get).toHaveBeenCalledWith({ calendarId: 'uat@example.com',
    eventId: eventId('booking', '42') })
  expect(patchEvent).toHaveBeenCalledWith({ calendarId: 'uat@example.com',
    eventId: eventId('booking', '42'), requestBody: { summary: 'Practice room: Member' } })
  expect(remove).toHaveBeenCalledWith({ calendarId: 'uat@example.com',
    eventId: eventId('booking', '42') })
  expect(pool.query).toHaveBeenLastCalledWith(expect.stringContaining("calendar_sync_status = 'deleted'"), ['42'])
})

test('event block uses its own ID and visible label', async () => {
  pool.query.mockResolvedValueOnce({ rows: [{ id: '7', slot_date: '2027-01-18',
    slot_time: '13:00', label: 'Orientation', removed_at: null }] })
  insert.mockResolvedValue({ data: {} })
  await syncBlock('7')
  expect(insert).toHaveBeenCalledWith(expect.objectContaining({
    requestBody: expect.objectContaining({ id: eventId('block', '7'),
      summary: 'Practice room blocked: Orientation' })
  }))
})
