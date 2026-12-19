import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'
import { useAuth } from './auth/AuthProvider'
import './BookingCalendar.css'

const TIMES = ['07:00', '09:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00']
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const addDays = (day, amount) => new Date(Date.parse(`${day}T00:00:00Z`) + amount * 86400000).toISOString().slice(0, 10)
const key = (date, time) => `${date}:${time}`
const canRequest = (weekState, date, time) =>
  weekState?.phase === 'individual_open' && weekState.mode === 'normal' &&
  Date.parse(`${date}T${time}:00+08:00`) - Date.now() >= 72 * 3600000

export default function BookingCalendar() {
  const { user } = useAuth()
  const [weeks, setWeeks] = useState([])
  const [week, setWeek] = useState('')
  const [bookings, setBookings] = useState([])
  const [requests, setRequests] = useState([])
  const [bands, setBands] = useState([])
  const [selected, setSelected] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const loadWeeks = async () => {
    try {
      const [states, own] = await Promise.all([apiFetch('/booking-weeks'), apiFetch('/bands/mine')])
      setWeeks(states.weeks)
      setBands(own.bands)
      setWeek(current => current || states.weeks.find(item => item.phase === 'individual_open')?.week || states.weeks[0]?.week || '')
    } catch (problem) { setError(problem.message) }
  }
  const refresh = async () => {
    if (!week) return
    try {
      const [slots, mine] = await Promise.all([
        apiFetch(`/bookings?week=${week}`), apiFetch(`/booking-requests/mine?week=${week}`)
      ])
      setBookings(slots.bookings)
      setRequests(mine.requests)
      setError('')
    } catch (problem) { setError(problem.message) }
  }
  useEffect(() => { loadWeeks() }, [])
  useEffect(() => { refresh() }, [week])
  const act = async (path, body = {}) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await apiFetch(path, { method: 'POST', body: JSON.stringify(body) })
      await refresh()
      setNotice(result.status === 'pending' ? 'Request submitted. An admin will decide it.' : `Slot ${result.status.replaceAll('_', ' ')}.`)
      return result
    } catch (problem) { setError(problem.message); return null }
    finally { setBusy(false) }
  }
  const state = weeks.find(item => item.week === week)
  const dates = week ? Array.from({ length: 7 }, (_, i) => addDays(week, i)) : []
  const bookingBySlot = new Map(bookings.map(item => [key(item.slot_date, item.slot_time), item]))
  const pendingBySlot = new Map(requests.filter(item => item.status === 'pending').map(item => [key(item.slot_date, item.slot_time), item]))
  const ownBandIds = new Set(bands.map(item => Number(item.id)))
  const selectedBooking = selected && bookingBySlot.get(key(selected.date, selected.time))
  const selectedRequest = selected && pendingBySlot.get(key(selected.date, selected.time))
  const eligible = selected && !selectedBooking && !selectedRequest && user.is_mr_certified &&
    canRequest(state, selected.date, selected.time)
  return <section className="booking-calendar" aria-labelledby="booking-calendar-title">
    <div className="booking-calendar-heading">
      <div><h2 id="booking-calendar-title">Practice room calendar</h2>
        <p>Choose a slot, then request it. Requests await admin approval.</p></div>
      <button onClick={() => { loadWeeks(); refresh() }}>Refresh</button>
    </div>
    <label className="booking-week-label">Week of{' '}
      <select value={week} onChange={e => { setWeek(e.target.value); setSelected(null) }}>
        <option value="">Choose a week</option>
        {weeks.map(item => <option key={item.week} value={item.week}>{item.week} · {item.phase.replaceAll('_', ' ')}</option>)}
      </select>
    </label>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {state && <p className="booking-week-phase">Week status: {state.phase.replaceAll('_', ' ')}. Times are Singapore time.</p>}
    {week && <div className="booking-grid-scroll"><div className="booking-grid" role="grid" aria-label={`Practice slots for week of ${week}`}>
      <div className="booking-grid-corner" />
      {dates.map((date, i) => <div className="booking-grid-day" key={date}>{DAYS[i]}<small>{date.slice(5)}</small></div>)}
      {TIMES.map(time => <div className="booking-grid-row" key={time}>
        <div className="booking-grid-time">{time}</div>
        {dates.map(date => {
          const booking = bookingBySlot.get(key(date, time))
          const pending = pendingBySlot.get(key(date, time))
          const open = canRequest(state, date, time)
          const mine = booking?.booking_type === 'individual' && Number(booking.user_id) === Number(user.id)
          const kind = booking ? mine ? 'mine' : booking.booking_type === 'band' ? 'band' : 'booked' :
            pending ? 'pending' : open ? 'available' : 'closed'
          const label = booking ? mine ? 'My booking' : booking.band_name || 'Booked' :
            pending ? 'Requested' : open ? 'Available' : 'Closed'
          return <button type="button" role="gridcell" key={date}
            className={`booking-slot booking-slot-${kind}`}
            aria-pressed={selected?.date === date && selected?.time === time}
            aria-label={`${date} at ${time}: ${label}`}
            onClick={() => setSelected({ date, time })}>
            <span>{label}</span>
          </button>
        })}
      </div>)}
    </div></div>}
    {selected && <div className="booking-selection">
      <h3>{selected.date} at {selected.time}</h3>
      {selectedBooking && <p>{selectedBooking.band_name || (Number(selectedBooking.user_id) === Number(user.id) ? 'Your confirmed booking' : 'Booked')}</p>}
      {selectedRequest && <p>Your request is pending. It does not hold the slot.</p>}
      {eligible && <button disabled={busy} onClick={() => act('/individual-booking-requests',
        { slot_date: selected.date, slot_time: selected.time })}>Request slot</button>}
      {selectedRequest && <button disabled={busy} onClick={() => act(`/booking-requests/${selectedRequest.id}/withdraw`)}>Withdraw request</button>}
      {selectedBooking?.booking_type === 'individual' && Number(selectedBooking.user_id) === Number(user.id) && user.role !== 'admin' &&
        <button disabled={busy} onClick={() => { if (window.confirm('Cancel this booking?')) act(`/bookings/${selectedBooking.id}/cancel`) }}>Cancel booking</button>}
      {selectedBooking && user.role === 'admin' &&
        <button disabled={busy} onClick={() => {
          const reason = window.prompt('Reason for admin cancellation (at least three characters):')
          if (reason !== null) act(`/bookings/${selectedBooking.id}/cancel`, { reason })
        }}>Cancel booking as admin</button>}
      {selectedBooking?.booking_type === 'band' && ownBandIds.has(Number(selectedBooking.band_id)) &&
        <button disabled={busy} onClick={() => { if (window.confirm('Release this band slot?')) act(`/bookings/${selectedBooking.id}/release`) }}>Release slot</button>}
      {!eligible && !selectedBooking && !selectedRequest && <p>This slot is not open for a new request{!user.is_mr_certified ? ' because MR certification is required' : ''}.</p>}
    </div>}
    <h3>My requests</h3>
    {requests.length ? <ul className="booking-request-list">{requests.map(request =>
      <li key={request.id}><strong>{request.slot_date} {request.slot_time}</strong> · {request.status.replaceAll('_', ' ')}
        {request.decision_reason && <span> · {request.decision_reason}</span>}
        {request.status === 'pending' && Date.parse(`${request.slot_date}T${request.slot_time}:00+08:00`) > Date.now() &&
          <button disabled={busy} onClick={() => act(`/booking-requests/${request.id}/withdraw`)}>Withdraw</button>}
      </li>)}</ul> : <p>No requests for this week.</p>}
  </section>
}
