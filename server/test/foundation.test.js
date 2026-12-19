const request = require('supertest')
const { withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')
const { parseTelegramId } = require('../scripts/uatGuard')

jest.mock('../db', () => {
  const actual = jest.requireActual('../db')
  return {
    ...actual,
    pool: { query: jest.fn() }
  }
})

const { pool } = require('../db')
const app = require('../index')

describe('UAT API route isolation', () => {
  test('legacy routes stay unavailable while the new session routes require authentication', async () => {
    await request(app).get('/api/ping').expect(200, { ok: true })
    await request(app).get('/api/session').expect(200, { authenticated: false })
    await request(app).get('/api/me').expect(401)
    await request(app).post('/api/onboarding').send({ display_name: 'Tester' }).expect(401)
    await request(app).post('/api/auth/login').send({}).expect(404)
    await request(app).post('/api/individual/book').send({}).expect(404)
    await request(app).post('/api/band/confirm-booking').send({}).expect(404)
  })

  test('readiness reflects schema availability without leaking errors', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ version: 1 }] })
    await request(app).get('/api/ready').expect(200, { ready: true, schema_version: 1 })
    pool.query.mockRejectedValueOnce(new Error('private connection detail'))
    const response = await request(app).get('/api/ready').expect(503)
    expect(response.body).toEqual({ ready: false })
  })
})

describe('transactional outbox primitive', () => {
  test('commits domain write and outbox insert on the same client', async () => {
    const client = {
      query: jest.fn(async sql => sql.includes('RETURNING id') ? { rows: [{ id: '10' }] } : { rows: [] }),
      release: jest.fn()
    }
    const result = await withTransaction(async connection => {
      await connection.query('UPDATE users SET status = $1 WHERE id = $2', ['pending', 1])
      return appendOutboxEvent(connection, {
        type: 'user.approval_requested', aggregateId: 1,
        deduplicationKey: 'approval-request:1', payload: { requestId: 1 }
      })
    }, { connect: async () => client })

    expect(result).toBe('10')
    expect(client.query.mock.calls.map(call => call[0])).toEqual([
      'BEGIN', 'UPDATE users SET status = $1 WHERE id = $2',
      expect.stringContaining('INSERT INTO outbox_events'), 'COMMIT'
    ])
    expect(client.release).toHaveBeenCalledTimes(1)
  })

  test('rolls back both writes when work fails', async () => {
    const client = { query: jest.fn(async () => ({ rows: [] })), release: jest.fn() }
    await expect(withTransaction(async connection => {
      await appendOutboxEvent(connection, {
        type: 'test', aggregateId: 1, deduplicationKey: 'test:1'
      })
      throw new Error('forced failure')
    }, { connect: async () => client })).rejects.toThrow('forced failure')
    expect(client.query.mock.calls.map(call => call[0])).toEqual([
      'BEGIN', expect.stringContaining('INSERT INTO outbox_events'), 'ROLLBACK'
    ])
    expect(client.release).toHaveBeenCalledTimes(1)
  })
})

test('Telegram IDs are validated as decimal strings', () => {
  expect(parseTelegramId('1234567890123', 'test')).toBe('1234567890123')
  expect(() => parseTelegramId('123abc', 'test')).toThrow()
  expect(() => parseTelegramId('4503599627370496', 'test')).toThrow()
})
