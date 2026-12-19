import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'

const TIMES = ['07:00', '09:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00']
const addDays = (day, amount) => new Date(Date.parse(`${day}T00:00:00Z`) + amount * 86400000).toISOString().slice(0, 10)

export default function WeekCalendar() {
  const [weeks, setWeeks] = useState([])
  const [week, setWeek] = useState('')
  const [bookings, setBookings] = useState([])
  const [ownBands, setOwnBands] = useState([])
  const [error, setError] = useState('')

  const refreshWeeks = async () => {
    try {
      const [data, bands] = await Promise.all([apiFetch('/booking-weeks'), apiFetch('/bands/mine')])
      setWeeks(data.weeks)
      setOwnBands(bands.bands)
      if (!week) setWeek(data.weeks.find(item => item.phase === 'individual_open')?.week || data.weeks[0]?.week || '')
      setError('')
    } catch (problem) { setError(problem.message) }
  }
  useEffect(() => { refreshWeeks() }, [])
  useEffect(() => {
    if (!week) return
    let active = true
    apiFetch(`/bookings?week=${week}`).then(data => { if (active) { setBookings(data.bookings); setError('') } })
      .catch(problem => { if (active) setError(problem.message) })
    return () => { active = false }
  }, [week])

  const selectedWeek = weeks.find(item => item.week === week)
  const dates = week ? Array.from({ length: 7 }, (_, index) => addDays(week, index)) : []
  const bySlot = new Map(bookings.map(item => [`${item.slot_date}:${item.slot_time}`, item]))
  const ownBandIds = new Set(ownBands.map(band => band.id))
  const release = async booking => {
    if (!window.confirm(`Release ${booking.band_name}'s slot on ${booking.slot_date} at ${booking.slot_time}?`)) return
    try {
      await apiFetch(`/bookings/${booking.id}/release`, { method: 'POST', body: JSON.stringify({}) })
      setBookings(previous => previous.filter(item => item.id !== booking.id))
      setError('')
    } catch (problem) { setError(problem.message) }
  }
  return <section aria-labelledby="calendar-title" style={{ marginTop: 32 }}>
    <h2 id="calendar-title">Practice room calendar</h2>
    <button onClick={refreshWeeks}>Refresh weeks</button>{' '}
    <label>Week of{' '}<select value={week} onChange={event => setWeek(event.target.value)}>
      <option value="">Choose a week</option>
      {weeks.map(item => <option key={item.week} value={item.week}>{item.week} — {item.phase.replaceAll('_', ' ')}</option>)}
    </select></label>
    {error && <p role="alert">{error}</p>}
    {selectedWeek && <p>Phase: <strong>{selectedWeek.phase.replaceAll('_', ' ')}</strong>. Confirmed band bookings occupy the slots shown below.</p>}
    {week && <div style={{ overflowX: 'auto' }}><table style={{ borderCollapse: 'collapse', minWidth: 700, width: '100%' }}>
      <thead><tr><th style={{ padding: 6 }}>Time</th>{dates.map(date => <th key={date} style={{ padding: 6 }}>{date}</th>)}</tr></thead>
      <tbody>{TIMES.map(time => <tr key={time}><th style={{ padding: 6 }}>{time}</th>
        {dates.map(date => {
          const booking = bySlot.get(`${date}:${time}`)
          return <td key={date} style={{ border: '1px solid #cbd3dc', padding: 6, background: booking ? '#d7e9fb' : '#fff' }}>
            {booking ? <>
              {booking.band_name || 'Booked'}
              {ownBandIds.has(booking.band_id) && <div><button onClick={() => release(booking)}>Release slot</button></div>}
            </> : 'Unbooked'}
          </td>
        })}
      </tr>)}</tbody>
    </table></div>}
  </section>
}
