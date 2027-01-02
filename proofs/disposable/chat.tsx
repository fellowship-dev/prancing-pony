import { render } from 'preact'
import { copyOut } from '../../web/src/dom.ts'
import { current, people } from '../../web/src/session.ts'
import { mountHeader, headRoom } from '../../web/src/rooms/header.tsx'
import { mountLog, clearLog, showLines, keepPinned, toBottom } from '../../web/src/lines/log.tsx'
import { answerInTheComposer, mountComposer, clearComposer } from '../../web/src/composer/composer.tsx'
import { answer as composer, grow, startLine, theBox } from '../../web/src/composer/box.ts'
import { Conversation, writeRefused, errors, invitationOf, reserve, deadline, readers, shared, warning, verifyPrefix, refused } from './conversation.ts'
import type { Message, Status } from './conversation.ts'
import type { Invite } from './client.ts'
import { capacity } from './protocol.ts'
import { fragment, parse } from './link.ts'
import { ClaimRoom, clearCheckout, pendingCheckout } from './claim.tsx'
import { localRoom, roomSelection, type SavedSeat as Seat } from './saved-room.ts'

declare const PRODUCTION_FREE: boolean

// Distinct names, one for each seat, for readers who keep the suggestion.
const suggestions = ['Fern', 'Hazel', 'Ash', 'Elm'] as const
type View = 'create' | 'preview' | 'return' | 'chat' | 'ended' | 'opening' | 'recover'
const byId = (id: string) => document.getElementById(id)!
const form = byId('composer') as HTMLFormElement
const log = byId('log')
const close = byId('close')
const share = byId('copy')
const client = new Conversation(location.origin, async (room, revise) => {
  const key = 'one-time-history:' + room
  await navigator.locks.request(key, () => {
    checkKept()
    const previous = localStorage.getItem(key)
    const next = revise(previous ? JSON.parse(previous) : undefined)
    try { localStorage.setItem(key, JSON.stringify(next)) }
    catch { throw Error('storage') }
  })
})
const browser = window as Window & { ponyFragment?: string }
const incoming = browser.ponyFragment
delete browser.ponyFragment
let seat: Seat | undefined
let invite: Invite | undefined
let status: Status | undefined
let view: View = 'opening'
let name: string = suggestions[0]
let ids: string[] = []
let saving = false
let refreshClaim = false
let closing = false
let notice = ''
let failed = false
let waiting: ReturnType<typeof setTimeout> | undefined
let held = false
let copy: 'copying' | 'copied' | 'manual' | 'hidden' | 'done' | undefined
let copyAttempt = 0
let listening: AbortController | undefined
let link = ''
let saved: Seat[] = []
let unheard: Status['seats'] = []
const wrote = new Map<string, number>()
let unsent: { id: string, text: string, refused?: boolean, unsure?: boolean } | undefined
let unseen = 0
let gone = false
const title = document.title

byId('join').replaceChildren()
mountHeader(byId('roomTitle'), byId('topic'))
mountLog(log)
mountComposer(form)
answerInTheComposer({ ...composer, send })
current.value = 'one-time'
clearComposer('one-time', current.value)
people.value = { display: Object.create(null), tags: Object.create(null) }

function chooseName(roster: Status) {
  const taken = new Set(roster.seats.map(s => s.name.toLowerCase()))
  return suggestions.find(s => !taken.has(s.toLowerCase())) ?? ''
}

const clock = (at: number) =>
  new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })

// An open page renews its time at least every 25 seconds. Both times are the
// relay's, so the clock of this device does not matter.
const renewed = 35_000

// The shared header names the room and says who is here.
function about(roster: Status) {
  const { seats, listening, remaining, count, expires, now } = roster
  const members = seats.map(s => {
    const you = s.seat === seat?.device.auth.seat
    const notes = [you && 'you', s.agent && 'agent',
      s.agent && (listening.includes(s.seat) ? 'listening' : 'paused'),
      view === 'chat' && !you && !listening.includes(s.seat) && s.connected != null && (now && !s.agent && s.connected <= now && s.connected >= now - renewed ? 'here now' : 'last connected ' + clock(s.connected))].filter(Boolean)
    return s.name + (notes.length ? ' (' + notes.join(', ') + ')' : '')
  })
  const plan = roster.plan
  if (plan) return [members.join(', ') || 'Nobody here yet', remaining + ' of ' + plan.seatLimit + ' seats left',
    count + ' of ' + plan.postLimit + (plan.postLimit === 1 ? ' message' : ' messages'), plan.state === 'active' && 'Subscription active']
    .filter(Boolean).join(' · ')
  const follows = expires === Math.max(...wrote.values()) + 2 * 60 * 60 * 1000
  return [members.join(', ') || 'Nobody here yet', remaining + ' of ' + capacity + ' seats left',
    count + (count === 1 ? ' message' : ' messages'), 'open until ' + clock(expires) + (follows ? ', 2 hours after the last message' : '')].join(' · ')
}

// The shared log holds these words until this device reads the history.
function unread() {
  if (view === 'create') return 'Start a room. Four seats, no account needed. ' + ((typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && document.body.dataset.claims ? 'Free writing lasts up to a day. The host can subscribe at a limit.' : deadline) + ' To join a room, open its invite.'
  if (view !== 'preview' && view !== 'return') return notice || 'Opening the room…'
  if (!status) return ''
  const { count } = status
  const enter = view === 'return' ? 'Return' : 'Join'
  return (count ? count + (count === 1 ? ' earlier message. ' : ' earlier messages. ') + enter + ' to read ' +
    (count === 1 ? 'it.' : 'them.') : 'No messages yet.') + (view === 'preview' ? ' Preview takes no seat. ' + (status.plan ? '' : deadline) : '')
}

function selectInvite() {
  const input = byId('fallback') as HTMLInputElement | null
  if (input) { input.focus(); input.select() }
}

async function copyInvite() {
  const attempt = ++copyAttempt
  if (copy === 'hidden') copy = 'manual'
  else {
    copy = 'copying'
    const copied = await copyOut(link)
    if (copy !== 'copying' || attempt !== copyAttempt) return
    copy = copied ? 'copied' : 'manual'
  }
  update()
  selectInvite()
}

function claimProof() {
  if (!(typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) || !seat || !status?.plan) return
  if (status.plan.delegate) return status.plan.delegate === seat.device.auth.seat ? seat.device.auth : undefined
  return seat.creator
}

function canClaim() {
  return (typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && status?.plan?.claimable && status.plan.state !== 'active'
}

function PlanNotice({ roster }: { roster: Status }) {
  const plan = roster.plan!
  if (plan.state === 'active') {
    if (roster.readOnly) return <p>Message limit reached. You can still read this room.</p>
    return <p>This room stays open while the subscription is active.
      {roster.warning && ' Near the ' + plan.postLimit + '-message limit.'}
    </p>
  }
  if (plan.state === 'blocked' || plan.state === 'lapsed') {
    const reason = plan.state === 'lapsed' ? 'The room needs an active subscription.' : 'This room reached a free limit.'
    return <p>{reason} Writing is paused. This room and its messages will be deleted at {clock(plan.deleteAt ?? roster.expires)}.</p>
  }
  return <p>Free writing ends at {clock(roster.expires)}.
    {plan.deleteAt != null && ' If unclaimed, this room will be deleted at ' + clock(plan.deleteAt) + '.'}
    {roster.readOnly ? ' The message limit has been reached. You can still read this room.' :
      roster.warning ? ' Near the ' + plan.postLimit + '-message limit.' : ''}
    {!roster.remaining && ' All free seats are taken.'}
  </p>
}

function refreshAfterClaim() {
  if (saving) refreshClaim = true
  else void act('refresh')
}

// One bar where the composer goes. It holds the join, then sharing.
function Admission() {
  const proof = claimProof()
  if (view === 'chat') return <>
    {(typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && status?.plan && <PlanNotice roster={status}/>}
    {(typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && status?.plan && proof && <a href="/rooms">My rooms</a>}
    {(typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && canClaim() && proof && seat && <ClaimRoom key={seat.device.auth.room + ':' + seat.device.auth.seat}
      proof={proof} seat={seat} onClaim={refreshAfterClaim}/>}
    {copy === 'copied' && <div role="status">Invite copied. Share it privately with your agent or another person.</div>}
    {copy === 'manual' && !!status?.remaining && <div class="entry">
      <label>Clipboard blocked. Select and copy the invite.
        <input class="field" id="fallback" readOnly value={link} onClick={selectInvite}/>
      </label>
      <button class="pony-button" onClick={selectInvite}>Select invite</button>
    </div>}
    {(typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && status?.plan && !seat?.creator && !status.plan.delegate && status.plan.state !== 'active' &&
      <details><summary>Hosting for your agent?</summary>
        <p>Give your agent this seat ID privately. Ask it to run handoff with that ID, then reopen this room.</p>
        <code id="handoff-seat">{seat?.device.auth.seat}</code>
      </details>}
    <details><summary>On a shared computer?</summary>
      <p>{shared}</p>
      {(typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && status?.plan?.state === 'active' && proof && seat && <ClaimRoom
        proof={proof} seat={seat} onClaim={refreshAfterClaim} accountOnly/>}
      <button class="pony-button" data-kind="ghost" disabled={saving} onClick={leaveDevice}>Forget this room on this device</button>
    </details>
  </>
  if (view === 'ended') return <button class="pony-button" data-kind="primary"
    onClick={() => location.assign('/create')}>Back to start</button>
  if (view === 'opening' || view === 'recover') return null
  const returning = view === 'return'
  return <>
    {view === 'create' && <p>{(typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && document.body.dataset.claims && <><a href="/rooms">My rooms</a> · </>}{typeof PRODUCTION_FREE !== 'undefined' && PRODUCTION_FREE
      ? <>Bringing an AI agent? Share the <a href="/agents.md">agent guide</a> or <a href="/agent.mjs" download>download the client</a>.</>
      : <>Private test, made-up messages only. Bringing an AI agent? Give it this address: it reads <a href="/agents.md">/agents.md</a>.</>}</p>}
    {view === 'create' && saved.map((room, i) => <div class="saved" key={room.device.auth.room}>
      <p>{describe(room)}</p>
      <button class="pony-button" data-kind={i ? '' : 'primary'} disabled={saving} onClick={() => comeBack(room)}>
        {room.joined ? 'Return to chat' : 'Try again'}
      </button>
      <button class="pony-button" data-kind="ghost" disabled={saving} onClick={() => askToForget(room)}>Forget this room on this device</button>
    </div>)}
    {(typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && status?.plan && <PlanNotice roster={status}/>}
    <p>{shared}</p>
    <p>{!returning ? warning : seat?.joined
      ? 'This device already holds your place as ' + seat.device.ticket.name + '. Returning uses no extra seat.'
      : 'We could not confirm that you joined as ' + seat?.device.ticket.name + '. Try again repeats the same request.'}</p>
    {view === 'preview' && <details><summary>Who can read this?</summary><p>{readers}</p></details>}
    <div class="entry">
      {!returning && <label>Your name
        <input class="field" id="name" autoComplete="off" value={name}
          disabled={saving || failed} onInput={e => { name = e.currentTarget.value }}
          onKeyDown={e => { if (e.key === 'Enter' && !e.isComposing) void act('enter') }}/>
      </label>}
      {!failed && <button class="pony-button" data-kind={view === 'create' && saved.length ? '' : 'primary'} id="accept" disabled={saving} onClick={() => act('enter')}>
        {returning ? seat?.joined ? 'Return to chat' : 'Try again' : view === 'preview' ? 'Join room' : 'Create room'}
      </button>}
    </div>
    <div role="status">{notice}</div>
  </>
}

function update() {
  const chatting = view === 'chat'
  headRoom({ name: (typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && document.body.dataset.claims ? 'Private room' : 'One-time room', visibility: 'private', topic: status && view !== 'recover' ? about(status) : '' })
  if (!chatting) clearLog(unread())
  const wasHidden = form.hidden
  form.hidden = !chatting || !!status?.readOnly || status?.plan?.state === 'blocked' || status?.plan?.state === 'lapsed'
  if (wasHidden && !form.hidden) grow()
  form.inert = saving || !!seat?.pending
  close.hidden = !chatting || !seat?.creator
  share.hidden = !chatting || !status?.remaining
  share.textContent = copy === 'hidden' ? 'Show invite' : 'Copy invite'
  share.dataset.kind = seat?.creator && !copy && !canClaim() ? 'primary' : ''
  render(<Admission/>, byId('join'))
  render(<>
    {chatting && (held && seat?.pending && (status?.plan?.state === 'lapsed' || status?.plan?.state === 'blocked')
      ? 'Your message is saved. Retry after writing resumes.' : notice)}
    {chatting && failed && unsent && unsent.id === seat?.pending?.id &&
      <span class="unsent"> {unsent.refused && !unsent.unsure ? 'Not sent yet' : 'Delivery not confirmed'}: “{unsent.text}”</span>}
    {chatting && !!unheard.length && '. ' + unheard.map(s => s.name).join(' and ') + ' will see this when ' +
      (unheard.length > 1 ? 'they listen' : 'it listens') + ' again, while the room is open.'}
    {chatting && !status?.plan && status?.readOnly ? ' Message limit reached. You can still read this room.' :
      chatting && !status?.plan && status?.warning && ' Near message limit.'}
    {failed && <button class="pony-button" disabled={!!waiting} onClick={() => act(closing ? 'close' : 'retry')}>Retry</button>}
  </>, byId('delivery'))
}

function storage() { return 'one-time:' + invite!.admission.room }

// This tab has seen the seat in storage. If it is gone, it was forgotten, and
// a copy in memory must not bring it back. The mark outlives a reload.
const mark = 'one-time-kept'
const keep = () => sessionStorage.setItem(mark, invite!.admission.room)
function checkKept() {
  if (gone || sessionStorage.getItem(mark) === invite!.admission.room && !localStorage.getItem(storage()))
    throw Error('forgotten')
}

function save() {
  checkKept()
  seat!.savedAt ??= Date.now()
  try { localStorage.setItem(storage(), JSON.stringify(seat)) }
  catch { throw Error('storage') }
  keep()
}

function restore() {
  checkKept()
  const saved = localStorage.getItem(storage())
  if (!saved) return undefined
  keep()
  const local: Seat = JSON.parse(saved)
  if (local.device.key !== invite!.key || local.device.ticket.admission.token !== invite!.admission.token)
    throw Error('denied')
  return local
}

async function remember() {
  const hash = await fragment(invite!)
  link = location.origin + '/' + hash
  sessionStorage.setItem('one-time', hash)
  history.replaceState(null, '', '/chat')
}

// What this device stored, newest first. Nothing leaves it before a choice.
// Legacy rooms expire within one day. A plan-enabled room can outlive that window.
function savedSeats() {
  return Object.keys(localStorage).filter(key => key.startsWith('one-time:')).flatMap((key): Seat[] => {
    try {
      const seat: Seat = JSON.parse(localStorage.getItem(key)!)
      return !seat.planEnabled && seat.savedAt && Date.now() - seat.savedAt > 24 * 60 * 60 * 1000 ? [] : [seat]
    } catch { return [] }
  }).sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0))
}

function describe({ joined, savedAt, device }: Seat) {
  const when = savedAt ? ', saved ' + clock(savedAt) : ''
  return joined ? 'Your seat as ' + device.ticket.name + when + '.'
    : 'Joining as ' + device.ticket.name + when + ' was never confirmed.'
}

function forget(room: string) {
  if ((typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE)) clearCheckout(room)
  for (const kind of ['one-time:', 'one-time-history:']) localStorage.removeItem(kind + room)
  if (sessionStorage.getItem('one-time')?.startsWith('#' + room)) sessionStorage.removeItem('one-time')
  if (sessionStorage.getItem(mark) === room) sessionStorage.removeItem(mark)
  saved = saved.filter(s => s.device.auth.room !== room)
}

const farewell = 'Forget this room on this device? Your seat and your name stay taken. To come back you need the invite, a free seat and another name.'
function askToForget(room: Seat) {
  if (!confirm(farewell)) return
  forget(room.device.auth.room)
  notice = 'Forgotten on this device.'
  update()
}

// Stop this page first. A late answer must not save the seat again.
function leaveDevice() {
  if (saving || !confirm(farewell)) return
  listening?.abort()
  saving = gone = true
  forget(invite!.admission.room)
  location.assign('/create')
}

async function comeBack(room: Seat) {
  seat = room
  invite = invitationOf(room)
  keep()
  view = 'return'
  await act('enter')
  if (notice === errors.get('closed or expired')) forget(room.device.auth.room)
}

async function preview() {
  seat = restore()
  if (seat?.creator && !seat.joined) { view = 'return'; return }
  status = await client.preview(invite!)
  if (seat) {
    // The roster settles a join whose reply was lost.
    seat.joined ||= status.seats.some(s => s.seat === seat!.device.auth.seat)
    view = 'return'
  }
  else {
    if (!status.remaining) throw Error('full')
    name = chooseName(status)
    view = 'preview'
  }
}

// Take in the latest roster, with any messages that came with it.
function arrive(next: Status, messages: Message[] = [], ack = 0) {
  for (const m of messages) wrote.set(m.name, m.ts)
  const answered = messages.filter(m => m.seq > ack).map(m => m.name)
  unheard = unheard.filter(s => !next.listening.includes(s.seat) && !answered.includes(s.name))
  if ((copy === 'manual' || copy === 'copying') && status && (next.count > status.count || next.seats.length > status.seats.length))
    copy = 'hidden'
  if (copy === 'copied' && status && (next.count > status.count || next.seats.length > status.seats.length)) copy = 'done'
  if (!next.remaining) copy = undefined
  status = next
}

async function load(ack?: number, accepted = seat!.pending) {
  const next = await client.read({ ...seat!, ...(accepted && { pending: accepted }) }, ids, ack)
  verifyPrefix(seat!.seen ?? [], next.ids)
  if (next.delivered) delete seat!.pending
  seat!.seen = next.ids
  if (next.status.plan) {
    seat!.planEnabled = true
    seat!.companions = next.status.seats.filter(s => s.seat !== seat!.device.auth.seat).map(s => s.name)
  }
  save()
  if (!ids.length) clearLog(next.ids.length ? '' : 'No messages yet. Share the invite to bring someone in.')
  arrive(next.status, next.messages, ack)
  ids = next.ids
  if (view === 'chat' && document.hidden) unseen += next.messages.filter(m => !m.mine).length
  document.title = (unseen ? '(' + unseen + ') ' : '') + title
  view = 'chat'
  update()
  if (next.messages.length) keepPinned(() => {
    showLines(next.messages.map(m => ({ nick: m.name, body: m.text, ts: m.ts })))
  })
  if (ack) toBottom()
}

function problem(error: unknown) {
  let code = error instanceof Error ? error.message : ''
  if (code === 'access limit' && seat?.pending && seat.retryAt) {
    const left = Math.ceil((seat.retryAt - Date.now()) / 1000)
    if (left > 0) {
      const accessWait = (error as { retryAfter?: number }).retryAfter ?? 1
      code = 'rate limited'
      error = refused(code, Math.max(left, accessWait))
    }
  }
  notice = code === 'full' && !status?.plan ? 'All four seats are taken. Return on the device you used to join, or start another room.' :
    errors.get(code) ?? 'Could not verify this conversation. Messages hidden.'
  failed = true
  unheard = []
  const limited = code === 'rate limited' || code === 'create limit'
  held = limited || code === 'pending'
  if (limited || code === 'access limit') hold((error as { retryAfter?: number }).retryAfter ?? 1)
  if (code === 'closed or expired' && view === 'chat') forget(invite!.admission.room)
  if (['closed or expired', 'denied', 'full', 'invalid', 'no seat', 'forgotten'].includes(code)) {
    if (code === 'forgotten' && invite) forget(invite.admission.room)
    view = 'ended'
    failed = false
    if (code !== 'full') status = undefined
    link = ''
    copy = undefined
  } else if (code === 'name occupied' || code === 'invalid name') {
    failed = false
  } else if (code === 'message size' || code === 'private') failed = false
  else if (!errors.has(code)) {
    if (view === 'chat') view = 'recover'
    ids = []
  }
}

// Sending again is up to the reader. Reading goes on meanwhile.
function hold(seconds: number) {
  clearTimeout(waiting)
  waiting = setTimeout(() => {
    waiting = undefined
    if (failed) notice = 'You can retry now.' + (seat?.pending ? ' Your message is saved.' : '')
    update()
  }, seconds * 1000)
}

async function listen() {
  if (view !== 'chat' || failed && !held) return
  const watcher = new AbortController()
  listening = watcher
  try {
    while (!watcher.signal.aborted && seat && status) {
      const next: Status = await client.watch(seat, status, 25000, watcher.signal)
      if (watcher.signal.aborted) return
      if (next.count !== ids.length) { await act('refresh'); return }
      arrive(next)
      update()
    }
  } catch (error) {
    if (!watcher.signal.aborted) { problem(error); update() }
  }
}

function restoreDraft(id: string) {
  if (unsent?.id !== id || theBox()?.value !== '') return false
  startLine(unsent.text)
  return true
}

type Action = 'enter' | 'send' | 'refresh' | 'retry' | 'close'
async function act(action: Action, text?: string) {
  if (saving) return false
  listening?.abort()
  saving = true
  closing = action === 'close'
  held &&= action === 'refresh'
  failed = held
  const before = notice
  if (action !== 'refresh') unheard = []
  notice = action === 'send' ? 'Sending…' : action === 'refresh' ? before :
    action === 'close' ? 'Closing…' : 'Opening the conversation…'
  update()
  let queued = false
  // Opening a room only reads. A saved message goes out on Send or Retry.
  const sending = action === 'send' || action === 'retry' && view === 'chat'
  try {
    if (view === 'create' && !invite) {
      seat = reserve(name)
      invite = invitationOf(seat)
      await remember()
    }
    if (view === 'opening') {
      await preview()
      notice = ''
      return true
    }
    await navigator.locks.request(storage(), async () => {
      const kept = restore()
      await remember()
      seat = kept ?? seat ?? reserve(name, invite)
      if (action === 'close') {
        await client.close(seat)
        view = 'ended'
        status = undefined
        forget(invite!.admission.room)
        notice = 'Room closed. No one can join or read from the relay.'
        return
      }
      if (!seat.joined || action === 'enter' || action === 'retry') {
        save()
        try { await client.join(seat) }
        catch (error) {
          if (!seat.joined && !seat.creator && error instanceof Error &&
              ['name occupied', 'invalid name'].includes(error.message)) {
            // The relay rejected this exact ticket. Let the reader choose
            // another name explicitly while this tab still holds the lock.
            name = seat.device.ticket.name
            localStorage.removeItem(storage())
            sessionStorage.removeItem(mark)
            seat = undefined
            view = 'preview'
          }
          throw error
        }
        save()
      }
      if (text !== undefined) {
        await client.queue(seat, text)
        unsent = { id: seat.pending!.id, text }
        delete seat.retryAt
        save()
        queued = true
      }
      const submitted = seat.pending
      let ack: number | undefined
      let limit: unknown
      let returnedDraft = false
      if (submitted && sending) {
        try {
          ack = await client.post(seat)
          delete seat.pending
          delete seat.retryAt
          save()
          unheard = status?.seats.filter(s => s.agent && !status!.listening.includes(s.seat)) ?? []
        }
        catch (e) {
          if (e instanceof Error && e.message === 'rate limited') {
            limit = e
            if (unsent) unsent.refused = true
            seat.retryAt = Date.now() + (e as Error & { retryAfter: number }).retryAfter * 1000
            save()
          }
          else {
            // The relay may have it. Say so until a reading settles it.
            if (!writeRefused(e)) { if (unsent) unsent.unsure = true; throw e }
            // Send restores its own draft. Retry has no composer callback.
            // After a reload or in another tab keep the encrypted request instead.
            if (action === 'send' || restoreDraft(submitted.id)) {
              queued = false
              delete seat.pending
              delete seat.retryAt
              unsent = undefined
              save()
              returnedDraft = true
            }
          }
        }
      }
      await load(ack, submitted)
      if (!seat.pending) { failed = held = false; unsent = undefined }
      else if (limit) throw limit
      else if (!held) {
        const left = Math.ceil(((seat.retryAt ?? 0) - Date.now()) / 1000)
        throw left > 0 ? refused('rate limited', left) : Error('pending')
      }
      if (ack) notice = 'Sent'
      else if (returnedDraft) notice = 'Message not sent. Your draft is in this tab.'
      else if (action !== 'refresh') notice = ''
    })
    return action !== 'send' || queued
  } catch (error) {
    problem(error)
    return queued
  } finally {
    saving = false
    update()
    if (refreshClaim && view === 'chat') {
      refreshClaim = false
      void act('refresh')
    } else void listen()
  }
}

function send(text: string) { return act('send', text) }
share.onclick = copyInvite
close.onclick = () => {
  if (confirm('Close this room for everyone? This cannot be undone.')) void act('close')
}
// Forgotten in another tab. Writing the seat again here would undo it.
window.onstorage = e => {
  if (!invite) {
    saved = savedSeats()
    if (view === 'create') update()
    return
  }
  if (e.key !== storage() || e.newValue || !seat?.joined) return
  gone = true
  listening?.abort()
  forget(invite.admission.room)
  location.assign('/create')
}
document.onvisibilitychange = () => {
  if (document.hidden) return
  unseen = 0
  document.title = title
}
window.onhashchange = () => location.reload()
window.onpagehide = () => listening?.abort()
window.onpageshow = e => {
  if (!e.persisted) return
  if (gone) location.replace('/create')
  else if ((typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && seat && pendingCheckout(seat)) location.reload()
  else if (view === 'chat') void act('refresh')
}

async function open() {
  try {
    if (!incoming && location.pathname === '/chat' && (typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && document.body.dataset.claims) {
      const selection = sessionStorage.getItem(roomSelection)
      if (selection) {
        sessionStorage.removeItem(roomSelection)
        const local = localRoom(selection)
        if (!local) throw Error('forgotten')
        await comeBack(local)
        return
      }
    }
    const hash = incoming || (location.pathname === '/chat' && sessionStorage.getItem('one-time'))
    if (!hash) {
      saved = savedSeats()
      if (location.pathname === '/chat' && !saved.length) throw Error('no seat')
      view = 'create'
      return
    }
    if (incoming) sessionStorage.removeItem(mark)
    try { invite = await parse(hash) } catch { throw Error('invalid') }
    checkKept()
    await remember()
    await preview()
    if (!incoming && (typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && seat?.joined && pendingCheckout(seat)) {
      if (canClaim() && claimProof()) await act('refresh')
      else clearCheckout(seat.device.auth.room)
    }
  } catch (e) { problem(e) }
  finally { update() }
}
void open()
