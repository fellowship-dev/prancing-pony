import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { AccountForm } from './claim.tsx'
import { localRoom, roomSelection } from './saved-room.ts'

type Listing = { room: string, count: number, active: boolean }
type Account = { signedIn: boolean, active: boolean, rooms: Listing[] }
type Action = 'status' | 'login' | 'logout'
const progress = { status: 'Checking sign-in…', login: 'Signing in…', logout: 'Signing out…' }
const failure = {
  status: 'Could not load your rooms. Check your connection and try again.',
  login: 'Could not sign in. Check your username and password and try again.',
  logout: 'Could not confirm sign-out. Check your account before leaving this browser.'
}

function MyRooms() {
  const [account, setAccount] = useState<Account>()
  const [busy, setBusy] = useState<Action>()
  const [error, setError] = useState('')
  const pending = useRef(false)
  async function run(action: Action, fields?: { username: string, password: string }) {
    if (pending.current) return
    pending.current = true
    setBusy(action)
    setError('')
    try {
      const res = await fetch('/account', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...fields }), redirect: 'error', signal: AbortSignal.timeout(15000)
      })
      if (!res.ok) throw Error()
      const next: Account = await res.json()
      if (typeof next.signedIn !== 'boolean' || !Array.isArray(next.rooms) ||
          (action === 'login' && !next.signedIn) || (action === 'logout' && next.signedIn)) throw Error()
      setAccount(next)
    } catch {
      if (action !== 'login') setAccount(undefined)
      setError(failure[action])
    } finally {
      pending.current = false
      setBusy(undefined)
    }
  }

  useEffect(() => {
    void run('status')
    const refresh = () => {
      if (!document.hidden && !pending.current) {
        // Hide any stale listing, but keep a signed-out form mounted across app switches.
        setAccount(current => current?.signedIn ? undefined : current)
        void run('status')
      }
    }
    const restore = (event: PageTransitionEvent) => { if (event.persisted) refresh() }
    window.addEventListener('pageshow', restore)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('pageshow', restore)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  function open(room: string) {
    try {
      if (!localRoom(room)) { void run('status'); return }
      sessionStorage.removeItem('one-time')
      sessionStorage.setItem(roomSelection, room)
      location.assign('/chat')
    } catch { setError('Allow browser storage to open this room.') }
  }

  const rooms = account?.signedIn ? account.rooms.map(row => ({ ...row, local: localRoom(row.room) })) : []
  return <main class="my-rooms">
    <header class="head">
      <h2>My rooms</h2>
      {account?.signedIn && <button class="pony-button" data-kind="ghost" disabled={!!busy}
        onClick={() => run('logout')}>Sign out</button>}
    </header>
    <section id="join" aria-label="Hosting account">
      {account?.signedIn ? <>
        <p><strong>{account.active ? 'Plan active' : 'Plan inactive'}</strong> · Rooms you’ve claimed</p>
        {!rooms.length && <p>No rooms claimed yet. When a free room reaches its limit, the host can claim it there.</p>}
        {rooms.some(row => !row.local) && <p>This browser doesn’t have all your room keys.
          Use the browser profile where you joined. Signing in can’t restore lost keys.</p>}
        <ul>{rooms.map(({ room, count, active, local }) => {
          const others = local?.companions
          const label = Array.isArray(others) && others.length ? 'With ' + others.join(', ') : 'Private room'
          return <li key={room}>
            <div><strong>{label}</strong>
              <div class="sub">Room {room.slice(0, 6)} · {count} {count === 1 ? 'message' : 'messages'}
                {!active && ' · Plan paused'}</div>
            </div>
            {local ? <button class="pony-button" disabled={!!busy} onClick={() => open(room)}>Open room</button>
              : <span>Key missing</span>}
          </li>
        })}</ul>
        <p class="sub">Signing out keeps your seats and keys in this browser. Anyone using this profile can still read saved rooms.</p>
      </> : account && <>
        <p>Sign in to find rooms you’ve claimed. To read messages, use the browser where you joined.</p>
        <AccountForm mode="login" busy={!!busy} submit={fields => void run('login', fields)}/>
      </>}
      <div role="status">{busy ? progress[busy] : error}</div>
      {!busy && !account && error && <button class="pony-button" onClick={() => run('status')}>Try again</button>}
      <a class="quiet" href="/create">Create room</a>
    </section>
  </main>
}

const root = document.getElementById('app')!
root.replaceChildren()
render(<MyRooms/>, root)
