import { useEffect, useState } from 'react'

function App() {
  const [health, setHealth] = useState('Checking API…')
  useEffect(() => {
    Promise.all([
      fetch('/api/ping').then(async response => response.ok && (await response.json()).ok === true),
      fetch('/api/ready').then(async response => response.ok && (await response.json()).ready === true)
    ])
      .then(([alive, ready]) => setHealth(alive && ready ? 'API and database ready' : 'Setup in progress'))
      .catch(() => setHealth('Setup in progress'))
  }, [])

  return (
    <main style={{ maxWidth: 560, margin: '10vh auto', padding: 24, fontFamily: 'system-ui, sans-serif' }}>
      <h1>Jukebox UAT</h1>
      <p>The Telegram booking app is being prepared.</p>
      <p role="status">{health}</p>
    </main>
  )
}

export default App
