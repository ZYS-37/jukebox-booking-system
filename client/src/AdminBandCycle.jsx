import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'
import { labelledDate } from './dateLabels'

const button = { padding: '8px 12px', margin: '4px 8px 4px 0', borderRadius: 6, border: '1px solid #8193a7', background: '#fff', cursor: 'pointer' }
const input = { padding: 8, margin: '4px 8px 4px 0', maxWidth: '100%' }

function LeaderSelect({ users, value, onChange, label }) {
  const [search, setSearch] = useState('')
  const matches = users.filter(user => !search ||
    (user.display_name + ' ' + (user.telegram_username || '')).toLowerCase().includes(search.toLowerCase()))
  return <div className="band-leader-select">
    <label>{label} search (optional)
      <input type="search" style={input} value={search} onChange={event => setSearch(event.target.value)}
        placeholder="Search name or Telegram handle" />
    </label>
    <label>{label}
      <select style={input} value={value} onChange={event => onChange(event.target.value)} required>
        <option value="">Choose approved leader</option>
        {users.filter(user => matches.includes(user) || String(user.id) === String(value)).map(user =>
          <option key={user.id} value={user.id}>{user.display_name} {user.telegram_username ? '(@' + user.telegram_username + ')' : ''}</option>)}
      </select>
    </label>
    {search && matches.length === 0 && <small>No matching approved accounts.</small>}
  </div>
}

function BandEditor({ band, users, onSaved }) {
  const [name, setName] = useState(band.name)
  const [type, setType] = useState(band.band_type)
  const [leaderId, setLeaderId] = useState(String(band.leader_user_id))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const save = async event => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await apiFetch('/admin/bands/' + band.id, {
        method: 'PUT', body: JSON.stringify({ name, band_type: type, leader_user_id: leaderId })
      })
      await onSaved()
      setNotice('Band updated. Any draft allocation preview for its bids must be created again.')
    } catch (problem) { setError(problem.message) } finally { setBusy(false) }
  }
  return <article className="band-editor">
    <strong>{band.name}</strong> ({band.band_type}) — leader {band.leader_name}
    <details>
      <summary>Edit band</summary>
      <form onSubmit={save} className="band-edit-form">
        <label>Band name<input style={input} value={name} onChange={event => setName(event.target.value)}
          required minLength={2} maxLength={80} /></label>
        <label>Band type<select style={input} value={type} onChange={event => setType(event.target.value)}>
          <option value="standard">Standard</option><option value="cbtr">Performance / CBTR</option>
          <option value="low_priority">Low priority</option>
        </select></label>
        <LeaderSelect users={users} value={leaderId} onChange={setLeaderId} label="Band leader" />
        <button style={button} disabled={busy}>Save band changes</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </details>
  </article>
}

function nextFutureMonday() {
  const today = new Date()
  const singapore = new Date(today.toLocaleString('en-US', { timeZone: 'Asia/Singapore' }))
  const days = (8 - singapore.getDay()) % 7 || 7
  const monday = new Date(Date.UTC(singapore.getFullYear(), singapore.getMonth(), singapore.getDate() + days))
  let week = monday.toISOString().slice(0, 10)
  const deadline = Date.parse(`${week}T00:00:00+08:00`) - 4 * 86400000 + 12 * 3600000
  if (Date.now() >= deadline) week = new Date(monday.getTime() + 7 * 86400000).toISOString().slice(0, 10)
  return week
}

function AllocationRow({ runId, row, onSaved }) {
  const [selected, setSelected] = useState(row.final_band_id === null ? '' : String(row.final_band_id))
  const [reason, setReason] = useState(row.override_reason || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      await apiFetch(`/admin/allocation-runs/${runId}/results/${row.id}`, {
        method: 'PUT', body: JSON.stringify({ final_band_id: selected ? Number(selected) : null, reason })
      })
      await onSaved()
    } catch (problem) { setError(problem.message) } finally { setBusy(false) }
  }
  return <article style={{ border: '1px solid #cbd3dc', borderRadius: 8, padding: 12, marginTop: 10 }}>
    <strong>{labelledDate(row.slot_date)} {row.slot_time}</strong>
    <div>Suggested: {row.suggested_band_name || 'Unallocated'} {row.explanation.is_tie && '(tie draw)'}</div>
    <div>Final: {row.final_band_name || 'Unallocated'} {row.override_reason && `— ${row.override_reason}`}</div>
    <details><summary>Candidates and loss reasons</summary>
      <ul>{row.explanation.candidates.map(candidate => <li key={candidate.id}>
        {candidate.band_name}: {candidate.score} points, rank {candidate.rank}, {candidate.reason.replaceAll('_', ' ')}
      </li>)}</ul>
    </details>
    <label>Final band{' '}
      <select style={input} value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="">No band</option>
        {row.explanation.candidates.map(candidate => <option key={candidate.id} value={candidate.band_id}>{candidate.band_name}</option>)}
      </select>
    </label>
    <input style={input} aria-label={`Override reason for ${row.slot_date} ${row.slot_time}`}
      placeholder="Reason if changing winner" value={reason} onChange={event => setReason(event.target.value)} />
    <button style={button} disabled={busy} onClick={save}>Save choice</button>
    {error && <p role="alert">{error}</p>}
  </article>
}

export default function AdminBandCycle() {
  const [week, setWeek] = useState(nextFutureMonday())
  const [weeks, setWeeks] = useState([])
  const [bands, setBands] = useState([])
  const [users, setUsers] = useState([])
  const [bandName, setBandName] = useState('')
  const [bandType, setBandType] = useState('standard')
  const [leaderId, setLeaderId] = useState('')
  const [run, setRun] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = async () => {
    try {
      const [weekData, bandData, userData] = await Promise.all([
        apiFetch('/booking-weeks'), apiFetch('/admin/bands'), apiFetch('/admin/users?status=approved')
      ])
      setWeeks(weekData.weeks)
      setBands(bandData.bands)
      setUsers(userData.users)
      setError('')
    } catch (problem) { setError(problem.message) }
  }
  useEffect(() => { refresh() }, [])
  const selectedWeek = weeks.find(item => item.week === week)

  const act = async (path, body = null) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await apiFetch(path, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) })
      await refresh()
      return result
    } catch (problem) { setError(problem.message); return null } finally { setBusy(false) }
  }
  const create = async event => {
    event.preventDefault()
    const result = await act('/admin/bands', { name: bandName, band_type: bandType, leader_user_id: leaderId })
    if (result) { setBandName(''); setNotice(`Created ${result.band.name}.`) }
  }
  const loadRun = async id => {
    try { setRun((await apiFetch(`/admin/allocation-runs/${id}`)).run); setError('') }
    catch (problem) { setError(problem.message) }
  }
  const preview = async () => {
    const result = await act('/admin/allocation-runs', { week })
    if (result) { await loadRun(result.runId); setNotice('Allocation preview saved. Review it before finalizing.') }
  }
  const finalize = async () => {
    if (!run || !window.confirm(`Finalize ${run.week}? This confirms ${run.results.filter(row => row.final_band_id !== null).length} band slots and opens individual requests.`)) return
    const result = await act(`/admin/allocation-runs/${run.id}/finalize`)
    if (result) { await loadRun(run.id); setNotice(`Finalized ${result.week}; ${result.confirmedBookings} band bookings confirmed. Bidding opened for ${result.nextWeek}.`) }
  }

  return <section aria-labelledby="band-cycle-title" style={{ marginTop: 32 }}>
    <h2 id="band-cycle-title">Band bidding and allocation</h2>
    <p>Week 0 bids close by Thursday 12:00 Singapore time in Week −1. Each band can win one slot. Finalization confirms band slots, opens Week 0 individual requests, and opens Week 1 band bidding.</p>
    <button style={button} onClick={refresh}>Refresh</button>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}

    <section className="band-management-card" aria-labelledby="manage-bands-title">
      <h3 id="manage-bands-title">Manage bands</h3>
      {bands.length ? bands.map(band => <BandEditor key={band.id} band={band} users={users} onSaved={refresh} />)
        : <p>No active bands yet.</p>}
    </section>
    <section className="band-management-card" aria-labelledby="create-band-title">
      <h3 id="create-band-title">Create band</h3>
      <form onSubmit={create} className="band-edit-form">
        <input style={input} aria-label="Band name" placeholder="Band name" value={bandName} onChange={event => setBandName(event.target.value)} required minLength={2} maxLength={80} />
        <select style={input} aria-label="Band type" value={bandType} onChange={event => setBandType(event.target.value)}>
          <option value="standard">Standard</option><option value="cbtr">Performance / CBTR</option><option value="low_priority">Low priority</option>
        </select>
        <LeaderSelect users={users} value={leaderId} onChange={setLeaderId} label="Band leader" />
        <button style={button} disabled={busy}>Create band</button>
      </form>
    </section>

    <h3>Target week</h3>
    <label>Monday{' '}<input type="date" style={input} value={week} onChange={event => { setWeek(event.target.value); setRun(null) }} /></label>
    <p>{selectedWeek ? `Phase: ${selectedWeek.phase}; bidding: ${selectedWeek.bidding_open ? 'open' : 'closed'}. Deadline: ${new Date(selectedWeek.deadline).toLocaleString('en-SG', { timeZone: 'Asia/Singapore' })} Singapore time.` : 'No week has been opened.'}</p>
    <button style={button} disabled={busy} onClick={() => act(`/admin/bidding-windows/${week}/open`)}>Open bidding</button>
    <button style={button} disabled={busy || !selectedWeek} onClick={() => act(`/admin/bidding-windows/${week}/close`)}>Close bidding</button>
    <button style={button} disabled={busy || !selectedWeek} onClick={preview}>Create preview</button>
    <div>
      <input style={input} aria-label="Allocation run ID" placeholder="Run ID" onKeyDown={event => { if (event.key === 'Enter') loadRun(event.currentTarget.value) }} />
      <small>Enter a saved run ID and press Enter to resume review.</small>
    </div>
    {run && <section>
      <h3>Allocation run #{run.id} — {run.status}</h3>
      <p>Snapshot: {run.bid_snapshot.length} bids. Seed: <code>{run.random_seed}</code></p>
      {run.results.length === 0 && <p>No eligible bids were submitted. Finalizing will confirm no band slots.</p>}
      {run.results.map(row => <AllocationRow key={`${run.id}:${row.id}`} runId={run.id} row={row} onSaved={() => loadRun(run.id)} />)}
      <button style={button} disabled={busy || run.status !== 'draft'} onClick={finalize}>Finalize allocation</button>
    </section>}
  </section>
}
