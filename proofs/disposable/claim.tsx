import { useEffect, useRef, useState } from 'preact/hooks'
import type { Seat } from './conversation.ts'
import type { Auth, Creator } from './protocol.ts'

const checkoutKey = 'one-time-checkout'

export function pendingCheckout(seat: Seat) {
  return sessionStorage.getItem(checkoutKey) === JSON.stringify([seat.device.auth.room, seat.device.auth.seat])
}

export function clearCheckout(room: string) {
  const marker = sessionStorage.getItem(checkoutKey)
  if (marker?.startsWith('[' + JSON.stringify(room) + ','))
    sessionStorage.removeItem(checkoutKey)
}

type Action = 'status' | 'signup' | 'login' | 'checkout' | 'claim' | 'logout'
type Account = { signedIn: boolean, active: boolean, paymentPending?: boolean, needsCheck?: boolean, url?: string, claimed?: boolean }
const progress: Record<Action, string> = {
  status: 'Checking subscription…', signup: 'Creating account…', login: 'Signing in…',
  checkout: 'Opening checkout…', claim: 'Claiming room…', logout: 'Signing out…'
}
const failure: Record<Action, string> = {
  status: 'Could not check the subscription. Try again.',
  signup: 'Could not create the account. Try again or sign in.',
  login: 'Could not sign in. Check your username and password and try again.',
  checkout: 'Could not open checkout. Try again.',
  claim: 'Could not confirm the claim. Check the subscription and try again.',
  logout: 'Could not sign out. Try again.'
}

export function ClaimRoom({ proof, seat, onClaim, accountOnly = false }: {
  proof: Creator | Auth
  seat: Seat
  onClaim: () => void
  accountOnly?: boolean
}) {
  const [open, setOpen] = useState(() => !accountOnly && pendingCheckout(seat))
  const [pending, setPending] = useState(open)
  const [account, setAccount] = useState<Account>()
  const [mode, setMode] = useState<'signup' | 'login'>('signup')
  const [busy, setBusy] = useState<Action>()
  const [message, setMessage] = useState('')
  const request = useRef<AbortController | undefined>(undefined)
  const heading = useRef<HTMLHeadingElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)

  async function run(action: Action, fields?: { username: string, password: string }) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(action)
    setMessage('')
    let navigating = false
    try {
      const reply = await fetch('/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify({ action, proof, ...fields }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      })
      if ((reply.status === 429 || reply.status === 503) && !controller.signal.aborted) {
        if (action === 'status' || action === 'checkout')
          setAccount({ signedIn: true, active: false, needsCheck: true })
        setMessage(reply.status === 429 ? 'Too many payment checks. Try again in a minute.' :
          'Payment service unavailable. Check again shortly.')
        return
      }
      if (!reply.ok) throw Error()
      const next: Account = await reply.json()
      if (controller.signal.aborted) return
      if (typeof next?.signedIn !== 'boolean' || typeof next.active !== 'boolean') throw Error()
      if (action === 'checkout' && !next.active && !next.paymentPending) {
        if (!next.signedIn || !next.url) throw Error()
        const url = new URL(next.url, location.origin)
        if (url.protocol !== 'https:' && (url.protocol !== 'http:' || url.origin !== location.origin))
          throw Error()
        sessionStorage.setItem(checkoutKey, JSON.stringify([seat.device.auth.room, seat.device.auth.seat]))
        setPending(true)
        location.assign(url.href)
        navigating = true
        return
      }
      if (next.active || next.paymentPending || action === 'logout') {
        clearCheckout(proof.room)
        setPending(false)
      }
      setAccount(next)
      if (next.active && action === 'status' && !accountOnly) onClaim()
      if (action === 'claim') {
        if (!next.claimed) throw Error()
        setMessage('Room claimed. Updating the conversation…')
        onClaim()
      }
    } catch {
      if (!controller.signal.aborted) {
        if (action === 'checkout') {
          clearCheckout(proof.room)
          setPending(false)
        }
        setMessage(failure[action])
      }
    } finally {
      if (!navigating && !controller.signal.aborted) {
        request.current = undefined
        setBusy(undefined)
      }
    }
  }

  useEffect(() => {
    if (open) void run('status')
    // A late response must not navigate after leaving the room or losing eligibility.
    return () => request.current?.abort()
  }, [])
  useEffect(() => {
    if (open) heading.current?.focus()
    else if (wasOpen.current) trigger.current?.focus({ preventScroll: true })
    wasOpen.current = open
  }, [open])

  if (!open) return <button ref={trigger} class="pony-button" data-kind={accountOnly ? 'ghost' : 'primary'} onClick={() => {
    setOpen(true)
    void run('status')
  }}>{accountOnly ? 'Hosting account' : 'Claim this room'}</button>

  return <section class="claim" aria-labelledby="claim-heading">
    <h3 id="claim-heading" ref={heading} tabIndex={-1}>{accountOnly ? 'Hosting account' : 'Claim this room'}</h3>
    {!accountOnly && <p>Subscribe to keep this room and add seats. New guests can read the full history.</p>}
    {!account && !busy && <button class="pony-button" data-kind="primary"
      onClick={() => run('status')}>Check subscription</button>}
    {accountOnly && account && !account.signedIn && <p>Signed out.</p>}
    {!accountOnly && account && !account.signedIn && <AccountForm
      mode={mode} busy={!!busy} submit={fields => void run(mode, fields)}
      toggle={() => {
        setMessage('')
        setMode(mode === 'signup' ? 'login' : 'signup')
      }}/>}
    {account?.signedIn && <div class="claim-actions">
      {!accountOnly && (account.active ? <button class="pony-button" data-kind="primary" disabled={!!busy || account.claimed}
        onClick={() => run('claim')}>Confirm claim</button> :
        account.needsCheck || account.paymentPending || pending ? <>
          <p>{account.needsCheck ? 'Signed in. Check your subscription before continuing.' :
            account.paymentPending ? 'Payment is pending or needs attention. No second purchase is needed. Ask the test operator to check the existing Stripe invoice, then check again.' :
            'Subscription activation hasn’t been confirmed. Check again if you completed checkout.'}</p>
          <button class="pony-button" data-kind="primary" disabled={!!busy}
            onClick={() => run('status')}>Check again</button>
          {pending && !account.needsCheck && !account.paymentPending && <button class="pony-button" data-kind="ghost" disabled={!!busy} onClick={() => {
            clearCheckout(proof.room)
            setPending(false)
            setMessage('')
          }}>Dismiss checkout</button>}
        </> : <button class="pony-button" data-kind="primary" disabled={!!busy}
          onClick={() => run('checkout')}>Continue to subscription checkout</button>)}
      <button class="pony-button" data-kind="ghost" disabled={!!busy} onClick={() => run('logout')}>Sign out</button>
    </div>}
    <div role="status">{busy ? progress[busy] : message}</div>
    <button class="pony-button" data-kind="ghost" disabled={!!busy} onClick={() => setOpen(false)}>{accountOnly ? 'Close account controls' : 'Close claim'}</button>
  </section>
}

export function AccountForm({ mode, busy, submit, toggle }: {
  mode: 'signup' | 'login'
  busy: boolean
  submit: (fields: { username: string, password: string }) => void
  toggle?: () => void
}) {
  return <form class="claim-fields" key={mode} onSubmit={event => {
      event.preventDefault()
      const fields = new FormData(event.currentTarget)
      const password = String(fields.get('password'))
      event.currentTarget.reset()
      submit({ username: String(fields.get('username')), password })
    }}>
      <label>Username
        <input class="field" name="username" autoComplete="username" required minLength={3}
          maxLength={32} pattern="[A-Za-z0-9_]{3,32}" disabled={busy}/>
      </label>
      <label>Password
        <input class="field" name="password" type="password" required
          autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
          minLength={mode === 'signup' ? 12 : undefined} disabled={busy}/>
      </label>
      {mode === 'signup' && <p>Username: 3–32 letters, digits or underscores. Password: 12 or more characters.</p>}
      <div class="claim-actions">
        <button class="pony-button" data-kind="primary" disabled={busy}>
          {mode === 'signup' ? 'Create account' : 'Sign in'}
        </button>
        {toggle && <button class="pony-button" data-kind="ghost" type="button" disabled={busy}
          onClick={toggle}>{mode === 'signup' ? 'Sign in instead' : 'Create an account instead'}</button>}
      </div>
    </form>
}
