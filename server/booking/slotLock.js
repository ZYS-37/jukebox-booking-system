async function lockSlot(client, date, time) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${date}:${time}`])
}
module.exports = { lockSlot }
