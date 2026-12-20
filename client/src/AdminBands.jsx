import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'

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
      setNotice('Band updated. Create a new preview if this band had a draft allocation.')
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

export default function AdminBands() {
  const [bands, setBands] = useState([])
  const [users, setUsers] = useState([])
  const [bandName, setBandName] = useState('')
  const [bandType, setBandType] = useState('standard')
  const [leaderId, setLeaderId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = async () => {
    try {
      const [bandData, userData] = await Promise.all([
        apiFetch('/admin/bands'), apiFetch('/admin/users?status=approved')
      ])
      setBands(bandData.bands)
      setUsers(userData.users)
      setError('')
    } catch (problem) { setError(problem.message) }
  }
  useEffect(() => { refresh() }, [])
  const create = async event => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await apiFetch('/admin/bands', {
        method: 'POST', body: JSON.stringify({
          name: bandName, band_type: bandType, leader_user_id: leaderId
        })
      })
      await refresh()
      setBandName('')
      setNotice('Created ' + result.band.name + '.')
    } catch (problem) { setError(problem.message) } finally { setBusy(false) }
  }

  return <section aria-labelledby="band-management-title">
    <h2 id="band-management-title">Band management</h2>
    <button style={button} onClick={refresh}>Refresh bands</button>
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
        <label>Band name<input style={input} value={bandName} onChange={event => setBandName(event.target.value)}
          required minLength={2} maxLength={80} /></label>
        <label>Band type<select style={input} value={bandType} onChange={event => setBandType(event.target.value)}>
          <option value="standard">Standard</option><option value="cbtr">Performance / CBTR</option>
          <option value="low_priority">Low priority</option>
        </select></label>
        <LeaderSelect users={users} value={leaderId} onChange={setLeaderId} label="Band leader" />
        <button style={button} disabled={busy}>Create band</button>
      </form>
    </section>
  </section>
}
