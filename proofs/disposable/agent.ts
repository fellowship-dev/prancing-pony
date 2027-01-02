import { constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Conversation, writeRefused, pause, deadline, errors, fromLink, invitationOf, reserve, warning, publicText, verifyPrefix } from './conversation.ts'
import type { Message, Remember, Seat, Status } from './conversation.ts'
import { fragment } from './link.ts'
import { cleanName } from './protocol.ts'

declare const PRODUCTION_FREE: boolean

type State = {
  origin: string
  seat: Seat
  seen: string[]
  deciding?: { after: number, through: number }
  // The decision a saved message answers, until that message is delivered.
  answering?: State['deciding']
  // That message turned out to be delivered. Kept until acknowledged.
  answered?: boolean
}

const file = '.pony-seat'
const [, , command, ...args] = process.argv
const print = (value: unknown) => console.log(JSON.stringify(value))
const fail = (code: string): never => { throw Error(code) }

function readPrivate(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || (info.mode & 0o777) !== 0o600 || info.uid !== process.getuid?.() ||
      info.size > 1024) fail('file')
    return readFileSync(fd, 'utf8').trim()
  } finally { closeSync(fd) }
}

function writePrivate(path: string, link: string) {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, link + '\n')
    fsyncSync(fd)
  } finally { closeSync(fd) }
}

function privateDatabase(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && (!info.isFile() || (info.mode & 0o777) !== 0o600 || info.uid !== process.getuid?.()))
    fail('file')
  return new DatabaseSync(path)
}

function conversation(origin: string) {
  const remember: Remember = (room, revise) => {
    const db = privateDatabase('.pony-history')
    try {
      db.exec('CREATE TABLE IF NOT EXISTS history (origin TEXT, room TEXT, data TEXT, PRIMARY KEY(origin, room)) STRICT')
      db.exec('BEGIN IMMEDIATE')
      const prior = db.prepare('SELECT data FROM history WHERE origin=? AND room=?').get(origin, room)
      const next = revise(prior ? JSON.parse(String(prior.data)) : undefined)
      db.prepare('INSERT INTO history VALUES(?,?,?) ON CONFLICT(origin,room) DO UPDATE SET data=excluded.data')
        .run(origin, room, JSON.stringify(next))
      db.exec('COMMIT')
    } finally { db.close() }
  }
  return new Conversation(origin, remember)
}

function openState() {
  const db = privateDatabase(file)
  db.exec('CREATE TABLE IF NOT EXISTS local (id INTEGER PRIMARY KEY, revision INTEGER, data TEXT) STRICT')
  const row = db.prepare('SELECT revision,data FROM local WHERE id=1').get()
  let revision = Number(row?.revision ?? 0)
  return {
    state: row ? JSON.parse(String(row.data)) as State : undefined,
    save(value: State) {
      const data = JSON.stringify(value)
      const changed = revision
        ? db.prepare('UPDATE local SET revision=revision+1, data=? WHERE id=1 AND revision=?').run(data, revision)
        : db.prepare('INSERT OR IGNORE INTO local VALUES(1,1,?)').run(data)
      if (!changed.changes) fail('busy')
      revision++
    },
    clearRejected() {
      db.prepare('DELETE FROM local WHERE id=1 AND revision=?').run(revision)
    },
    close() { db.close() }
  }
}

function describe(status: Status) {
  return {
    occupants: status.seats.map(s => ({
      name: s.name, ...(s.agent ? { listening: status.listening.includes(s.seat) } : {})
    })),
    remaining: status.remaining, messages: status.count, warning,
    ...(status.plan ? { plan: status.plan, ...(status.plan.state !== 'active' && { expires: status.expires }) } :
      { expires: status.expires, deadline })
  }
}

async function enter(store: ReturnType<typeof openState>) {
  const [source, name, dest] = args
  if (!source || name === undefined || (command === 'create' && !dest)) fail('usage')
  const { origin, invite } = command === 'create' ? { origin: source, invite: undefined }
    : await fromLink(readPrivate(source))
  const client = conversation(origin)
  const state: State = store.state ?? { origin, seat: reserve(name, invite, true), seen: [] }
  const { seat } = state
  if (state.origin !== origin || seat.device.ticket.name !== cleanName(name) ||
    Boolean(seat.creator) !== (command === 'create') ||
    (invite && (await fragment(invitationOf(seat))) !== (await fragment(invite)))) fail('occupied')
  if (command === 'create' && lstatSync(dest, { throwIfNoEntry: false })) fail('file')
  store.save(state)
  let plan
  try { plan = await client.join(seat) }
  catch (e) {
    if (!seat.joined && !seat.creator && e instanceof Error &&
      ['name occupied', 'invalid name', 'full', 'closed or expired', 'denied'].includes(e.message))
      store.clearRejected()
    throw e
  }
  store.save(state)
  if (command === 'create') writePrivate(dest, origin + '/' + await fragment(invitationOf(seat)))
  print({ joined: seat.device.ticket.name, inviteSaved: !!seat.creator, warning, ...(plan ? { plan } : { deadline }) })
}

async function run(store: ReturnType<typeof openState>, state: State) {
  const { seat } = state
  const client = conversation(state.origin)
  const save = () => store.save(state)
  const safe = (messages: Message[]) => messages.map(m => ({ ...m, text: publicText(seat, m.text) }))
  const delivery = () => {
    delete seat.pending
    if (state.answering) state.answered = true
    delete state.answering
  }
  if (!seat.joined) fail('missing')
  if ((typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) && command === 'handoff') {
    if (!seat.creator || args.length !== 1) return fail('usage')
    const response = await fetch(state.origin + '/claim', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
      headers: { 'Content-Type': 'application/json', Origin: state.origin },
      body: JSON.stringify({ action: 'handoff', proof: seat.creator, seat: args[0] })
    })
    if (!response.ok) return fail('denied')
    return print({ claimDelegated: true })
  }
  if (command === 'close') {
    await client.close(seat)
    return print({ closed: true })
  }
  if (seat.pending && command === 'send') fail('pending')
  if (command === 'send' || command === 'retry') {
    if (command === 'send') {
      await client.queue(seat, readFileSync(0, 'utf8').trimEnd())
      state.answering = state.deciding
      delete state.deciding
      delete state.answered
      save()
    }
    if (!seat.pending) fail('nothing')
    const submitted = seat.pending
    const seq = await client.post(seat).catch(error => {
      // A retry can span a temporary pause. Keep the original envelope and
      // any question it answers until delivery or a permanent refusal.
      if (command === 'retry' && error instanceof Error && error.message === 'writing paused') fail('paused retry')
      if (writeRefused(error)) {
        delete seat.pending
        if (state.answering) state.deciding = { ...state.answering, through: state.deciding?.through ?? state.answering.through }
        delete state.answering
        save()
      }
      throw error
    })
    delivery()
    save()
    const fresh = await client.read({ ...seat, pending: submitted }, state.seen, seq, AbortSignal.timeout(2_000))
      .catch(() => undefined)
    if (!fresh) return print({ sent: seq })
    // A peer can write between receipt and reply. Do not acknowledge their new line.
    const other = fresh.messages.find(m => !m.mine)
    state.seen = other ? fresh.ids.slice(0, other.seq - 1) : fresh.ids
    delete seat.pending
    delete state.answering
    save()
    return print({ sent: seq })
  }
  if (command === 'read' || command === 'resume') {
    if (command === 'resume' && !state.deciding && !state.answering && !state.answered) fail('nothing')
    const { messages, ids, delivered } = await client.read(seat)
    verifyPrefix(state.seen, ids)
    if (delivered) { delivery(); save() }
    // Only now is it known whether the question still waits for its answer.
    const pending = state.deciding ?? (command === 'resume' ? state.answering : undefined)
    if (!pending && command === 'resume')
      return print({ interrupted: false, answered: true, messages: [] })
    if (pending && command === 'resume')
      return print({ interrupted: true, messages: safe(messages.filter(m =>
        !m.mine && m.seq > pending.after && m.seq <= pending.through)) })
    if (!pending) { state.seen = ids; save() }
    return print({ messages: safe(messages), interrupted: !!pending })
  }
  if (command === 'ack') {
    if (!state.deciding && state.answering) fail('pending')
    if (!state.deciding && !state.answered) fail('nothing')
    delete state.deciding
    delete state.answered
    save()
    return print({ acknowledged: true })
  }
  if (command !== 'wait') fail('usage')
  if (state.deciding) fail('interrupted')
  const seconds = Number(args[0] ?? 30)
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) fail('usage')
  const end = performance.now() + seconds * 1000
  const stop = AbortSignal.timeout(seconds > 0 ? seconds * 1000 : 2_000)
  let status: Status | undefined
  do {
    try {
      if (!status || status.count !== state.seen.length) {
        const { messages, ids, status: next, delivered } = await client.read(seat, state.seen, undefined, stop)
        if (delivered) delivery()
        status = next
        const incoming: Message[] = messages.filter(m => !m.mine)
        if (incoming.length) {
          state.deciding = { after: state.seen.length, through: ids.length }
          delete state.answered
        }
        state.seen = ids
        save()
        if (incoming.length) return print({ messages: safe(incoming) })
      }
      const ms = Math.min(30000, Math.ceil(end - performance.now()))
      if (ms <= 0) return print({ messages: [] })
      status = await client.watch(seat, status, ms, stop)
    } catch (error) {
      if (stop.aborted) return print({ messages: [] })
      if (!(error instanceof Error) || error.message !== 'offline' || seconds === 0) throw error
      status = undefined
      try { await pause(1000, stop) }
      catch (aborted) {
        if (stop.aborted) return print({ messages: [] })
        throw aborted
      }
    }
  } while (true)
}

async function main() {
  process.umask(0o077)
  if (command === 'save') {
    const link = readFileSync(0, 'utf8').trim()
    await fromLink(link)
    writePrivate(args[0], link)
    return print({ inviteSaved: true })
  }
  if (command === 'preview') {
    const { origin, invite } = await fromLink(readPrivate(args[0]))
    const status = await conversation(origin).preview(invite)
    return print({ previewTakesNoSeat: true, ...describe(status) })
  }
  const commands = ['create', 'join', 'send', 'retry', 'close', 'read', 'wait', 'ack', 'resume']
  if (typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE) commands.push('handoff')
  if (!commands.includes(command)) fail('usage')
  const gate = privateDatabase('.pony-command')
  try {
    try { gate.exec('BEGIN IMMEDIATE') }
    catch (error) {
      if ((error as { errcode?: number }).errcode === 5) fail('command running')
      throw error
    }
    const store = openState()
    try {
      if (command === 'create' || command === 'join') return await enter(store)
      await run(store, store.state ?? fail('missing'))
    } finally { store.close() }
  } finally { gate.close() }
}

const help = 'Node 24. create ORIGIN NAME NEW_FILE | save NEW_FILE (stdin) | preview FILE | join FILE NAME | read | wait [0..3600 seconds] | send (stdin) | retry | resume | ack | close' +
  (typeof PRODUCTION_FREE === 'undefined' || !PRODUCTION_FREE ? ' | handoff VERIFIED_SEAT_ID (private subscription server only)' : '') +
  '. Wait ends when a new message arrives or its time runs out. Use a private directory per seat.'
const hints = new Map([
  ['incomplete', 'Could not verify all promised messages. Retry from the same directory.'],
  ['command running', 'Another command is running. Let it finish or stop it first.'],
  ['busy', 'Seat changed. Inspect its state before continuing.'],
  ['missing', 'Create or join first in this directory.'],
  ['file', 'Use a new invite file for writing. Reading needs a private file with mode 0600.'],
  ['occupied', 'Use another private directory for that seat.'],
  ['nothing', 'No such outstanding action.'],
  ['interrupted', 'A decision is pending. Use resume, then send a reply or ack without replying.'],
  ['paused retry', errors.get('writing paused') + ' Your message is saved. Run retry after writing resumes.'],
  ['pending', 'Send unconfirmed. Use retry to check the same message.'],
  ['usage', help]
])
try { await main() }
catch (e) {
  const code = e instanceof Error ? e.message : ''
  console.error(hints.get(code) ?? errors.get(code) ?? 'Could not complete the request. Check private files and room access.')
  process.exitCode = 1
}
