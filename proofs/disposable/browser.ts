import { device, replay, seal } from './client.ts'
import type { Invite, Device } from './client.ts'
import { capacity, cleanName, maxBytes } from './protocol.ts'
import type { Envelope } from './protocol.ts'
import { parse } from './link.ts'
import { errors as shared, warning } from './conversation.ts'
import type { Request, Response } from './wire.ts'
import type { Relay } from './relay.ts'

type Status = ReturnType<Relay['preview']>
type Local = {
  device: Device
  pending?: { envelope: Envelope, acknowledged?: number }[]
  disconnected?: boolean
  seen?: string[]
}

const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const door = find<HTMLFormElement>('#door')
find('#door p').textContent = warning
const room = find('section')
const log = find('#history')
const alert = find('[role=alert]')
const field = find<HTMLTextAreaElement>('textarea')
const retry = find('#retry')
const reply = find<HTMLFormElement>('#reply')
const hash = location.hash
history.replaceState(null, '', '/')
let invite: Invite
let storage: string
let transcript = ''

const errors = new Map([
  ['name occupied', 'That name is taken. Choose another.'],
  ['invalid name', shared.get('invalid name')!],
  ['closed or expired', 'This room has closed or expired.'],
  ['full', 'Room full. Reopen on a device that already joined.'],
  ['denied', 'Invite or device refused. Reopen the original link.'],
  ['rate limited', 'Wait two seconds, then retry the saved message.'],
  ['read only', 'Message limit reached. You can still read the room.'],
  ['storage', 'Device storage unavailable. Allow site storage, then retry.'],
  ['offline', 'No confirmation. Retry on this device to check the saved request.']
])

async function request(action: Exclude<Request, { op: 'create' }>): Promise<Response> {
  const response = await fetch('/relay', {
    method: 'POST', body: JSON.stringify(action), headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(action.op === 'read' ? 90000 : 6000)
  }).catch(() => { throw Error('offline') })
  if (!response.ok) throw Error('offline')
  const result: Response = await response.json()
  if (result.error) throw Error(result.error === 'wait' ? 'rate limited' : result.reason ?? 'denied')
  return result
}

function notice(text: string, button = '') {
  alert.textContent = text
  alert.hidden = !text
  retry.hidden = !button
  retry.textContent = button
}

function roster({ remaining, seats, count, expires }: Status) {
  find('#roster').textContent = seats.length ? 'Members · ' + seats.map(s => s.name).join(', ') : 'Nobody has joined yet'
  find('#limits').textContent = remaining + ' of ' + capacity + ' seats open · ' + count +
    (count === 1 ? ' message' : ' messages') + ' · Expires ' +
    new Date(expires).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function save(state: Local) {
  try {
    localStorage.setItem(storage, JSON.stringify(state))
  } catch {
    throw Error('storage')
  }
}

function line(seq: number, name: string, text: string) {
  const row = document.createElement('article')
  row.className = 'pony-line'
  row.innerHTML = '<span class="pony-line__time"></span><div class="pony-line__body"><b></b><div class="pony-line__text"></div></div>'
  row.querySelector('span')!.textContent = '#' + seq
  row.querySelector('b')!.textContent = name
  row.querySelector('.pony-line__text')!.textContent = text
  return row
}

async function read(state: Local) {
  find('#loading').hidden = false
  const { snapshot, status } = await request({
    op: 'read', ticket: state.device.ticket
  })
  if (!snapshot || !status) throw Error('incomplete')
  const texts = await replay(state.device, snapshot)
  if (texts.length !== status.count || state.seen?.some((id, i) => snapshot.entries[i]?.id !== id))
    throw Error('incomplete')
  for (const { envelope, acknowledged } of state.pending ?? []) {
    const ack = snapshot.entries[(acknowledged ?? 0) - 1]
    if (!ack || ack.id !== envelope.id || ack.seat !== state.device.auth.seat ||
        ack.body !== envelope.body) throw Error('incomplete')
  }
  delete state.pending
  state.seen = snapshot.entries.map(e => e.id)
  const lines: string[] = []
  const rows = snapshot.entries.map(({ seq, seat }, i) => {
    const name = status.seats.find(s => s.seat === seat)?.name
    if (!name) throw Error('missing author')
    lines.push('#' + seq + ' ' + name + '\n' + texts[i])
    return line(seq, name, texts[i])
  })
  save(state)
  transcript = lines.join('\n\n')
  roster(status)
  log.replaceChildren(...rows)
  room.hidden = false
  log.scrollTop = log.scrollHeight
  find('[role=status]').textContent = 'Joined as ' + state.device.ticket.name + ' · ' +
    (texts.length ? 'All ' + texts.length + ' loaded' : 'Start the conversation') +
    (status.readOnly ? ' · Read only' : status.warning ? ' · Near message limit' : ' · Refresh for new messages')
  reply.hidden = status.readOnly
}

type Intent = 'open' | 'join' | 'send' | 'refresh' | 'disconnect' | 'retry'

async function act(intent: Intent) {
  const state: Local | null = JSON.parse(localStorage.getItem(storage) ?? 'null')
  if (state && (state.device.key !== invite.key || state.device.ticket.admission.token !== invite.admission.token))
    throw Error('denied')
  if (!state && intent !== 'join') {
    const { status } = await request({ op: 'preview', admission: invite.admission })
    if (!status) throw Error('incomplete')
    roster(status)
    if (!status.remaining) throw Error('full')
    door.hidden = false
    return
  }
  const local = state ?? { device: device(invite, cleanName(find<HTMLInputElement>('#name').value)) }
  if (intent === 'disconnect' || (local.disconnected && intent !== 'retry')) {
    local.disconnected = true
    save(local)
    if (intent === 'disconnect') field.value = ''
    notice('Disconnected. Your seat stays taken. The room stays open.', 'Reconnect')
    return
  }
  local.disconnected = false
  save(local)
  if (!state || intent === 'retry' || intent === 'open') {
    try {
      await request({ op: 'join', ticket: local.device.ticket })
    } catch (error) {
      if (error instanceof Error && ['name occupied', 'invalid name', 'full'].includes(error.message)) {
        localStorage.removeItem(storage)
        door.hidden = error.message === 'full'
      }
      throw error
    }
  }
  if (intent === 'send') {
    const envelope = await seal(local.device, field.value)
    local.pending ??= []
    local.pending.push({ envelope })
    save(local)
    field.value = ''
  }
  const pending = local.pending ?? []
  for (const item of pending) {
    if (item.acknowledged) continue
    try {
      const result = await request({ op: 'post', auth: local.device.auth, envelope: item.envelope })
      if (!result.seq) throw Error('incomplete')
      item.acknowledged = result.seq
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'read only') throw error
      const failed = pending.filter(entry => !entry.acknowledged).length
      local.pending = pending.filter(entry => entry.acknowledged)
      notice('Message limit reached. Unsent messages · ' + failed)
      break
    }
    save(local)
  }
  await read(local)
}

async function run(intent: Intent) {
  const main = find('main')
  if (main.inert) return
  main.inert = true
  notice('')
  room.hidden = door.hidden = true
  transcript = ''
  log.replaceChildren()
  try {
    await navigator.locks.request(storage, () => act(intent))
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    const again = ['closed or expired', 'denied', 'full'].includes(code) || !door.hidden ? '' : 'Retry'
    notice(errors.get(code) ?? 'Could not verify the entire history. Messages hidden.', again)
  } finally {
    find('#loading').hidden = true
    main.inert = false
  }
}

door.onsubmit = event => { event.preventDefault(); void run('join') }
reply.onsubmit = event => {
  event.preventDefault()
  if (!field.value.trim() || new TextEncoder().encode(field.value).length > maxBytes) {
    notice('Enter a message up to ' + maxBytes + ' bytes.')
    return
  }
  void run('send')
}
retry.onclick = () => run('retry')
find('#refresh').onclick = () => run('refresh')
find('#disconnect').onclick = () => run('disconnect')
find('#download').onclick = () => {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([transcript], { type: 'text/plain' }))
  a.download = 'room.txt'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
window.onhashchange = () => location.reload()

async function open() {
  try {
    const active = sessionStorage.getItem('active')
    if (hash) sessionStorage.removeItem('active')
    const link = hash || (active && sessionStorage.getItem(active))
    if (!link) throw Error()
    invite = await parse(link)
    storage = 'room:' + invite.admission.room
    sessionStorage.setItem(storage, link)
    sessionStorage.setItem('active', storage)
  } catch {
    notice('Cannot open this invitation. Check the full link and allow storage.')
    return
  }
  await run('open')
}
void open()
