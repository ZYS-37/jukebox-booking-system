async function appendOutboxEvent(client, event) {
  const { type, aggregateId, deduplicationKey, payload = {} } = event
  if (!type || !aggregateId || !deduplicationKey) {
    throw new Error('Outbox event type, aggregateId, and deduplicationKey are required.')
  }

  const result = await client.query(
    `INSERT INTO outbox_events (event_type, aggregate_id, deduplication_key, payload)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (deduplication_key) DO NOTHING
     RETURNING id`,
    [type, String(aggregateId), deduplicationKey, JSON.stringify(payload)]
  )
  return result.rows[0]?.id ?? null
}

module.exports = { appendOutboxEvent }
