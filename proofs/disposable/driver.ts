import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { Endpoint } from './endpoint.ts'
import { dispatch } from './wire.ts'

process.umask(0o077)
const [, , role, mode = 'script'] = process.argv
if (role !== 'relay' && role !== 'A' && role !== 'B' && role !== 'reader' && role !== 'browser')
  throw Error('expected relay, A, B, reader or browser')
if (mode !== 'script' && !(mode === 'manual' && ['A', 'B'].includes(role))
    && !(mode === 'missing' && role === 'B')) throw Error('invalid mode')
const node = role === 'relay' || role === 'browser' ? undefined : new Endpoint(role, mode)
const endpoint = role === 'browser' ? new (await import('./browser-trial.ts')).BrowserTrial() : node
const relay = role === 'relay' ? new (await import('./relay.ts')).Relay('trial.sqlite') : undefined

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 256 * 1024) throw Error('too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

let busy = false
async function handle(req: IncomingMessage, local: boolean) {
  const route = req.method + ' ' + req.url
  if (req.headers.origin || busy) throw Error('unavailable')
  busy = true
  try {
    if (local && node && route === 'POST /operate') {
      const { action, value } = JSON.parse(await body(req))
      return await node.operate(action, value)
    }
    if (local) throw Error('invalid')
    if (route === 'GET /status') return endpoint?.status() ?? { role }
    if (relay && route === 'POST /rpc')
      return dispatch(relay, JSON.parse(await body(req)), req.socket.remoteAddress ?? 'forward')
    if (!endpoint) throw Error('invalid')
    if (node && route === 'POST /invite') return node.invite()
    if (node && route === 'POST /reconnect') {
      node.reconnect()
      return node.status()
    }
    switch (route) {
      case 'POST /bootstrap': endpoint.bootstrap(JSON.parse(await body(req))); break
      case 'GET /next': return endpoint.next()
      case 'POST /accept': await endpoint.accept(JSON.parse(await body(req))); break
      default: throw Error('invalid')
    }
    return endpoint.status()
  } finally {
    busy = false
  }
}

function server(local: boolean) {
  return createServer({ requestTimeout: 10000 }, async (req, res) => {
    res.setHeader('cache-control', 'no-store')
    res.setHeader('content-type', 'application/json')
    try {
      res.end(JSON.stringify(await handle(req, local)) + '\n')
    } catch {
      res.writeHead(400)
      res.end('{"error":"refused"}\n')
    }
  })
}

if (node) server(true).listen('operator.sock')
const http = server(false)
http.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1', () => {
  const address = http.address()
  if (address && typeof address !== 'string')
    console.log(JSON.stringify({ role, port: address.port, ready: true }))
})
