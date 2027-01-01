import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loopback, privately, type PrivateHost, type ExtraRoute } from './fixture.ts'
import { Relay } from './relay.ts'
import { assets } from './room-assets.ts'
import { roomExchange } from './room-exchange.ts'
import type { Packet } from './wire.ts'

export async function openRoom(relay: Relay, at: number | PrivateHost = 8787, extra?: ExtraRoute) {
  const replies = new AsyncLocalStorage<ServerResponse>()
  const handle = roomExchange(relay)
  const exchange = async (packet: Packet, signal: AbortSignal) => {
    const http = replies.getStore()
    const source = http?.req.socket.remoteAddress
    if (!http || !source) throw Error('denied')
    const result = await handle(packet, signal, source)
    if (result.error === 'wait')
      http.writeHead(429, { 'Retry-After': String(result.retryAfter) })
    return result
  }
  const room = await (typeof at === 'number' ? loopback(await assets(undefined, !!extra), exchange, at, extra)
    : privately(await assets(at.origin, !!extra), exchange, at, extra))
  room.server.prependListener('request', (_, res) => replies.enterWith(res))
  return room
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.umask(0o077)
  const relay = new Relay('one-time.sqlite')
  const [, , port = '8787', origin, address, key, cert] = process.argv
  const at = port === 'private'
    ? { origin, address, key: readFileSync(key), cert: readFileSync(cert) } : Number(port)
  const { origin: ready } = await openRoom(relay, at)
  console.log('Private room server ready at ' + ready)
}
