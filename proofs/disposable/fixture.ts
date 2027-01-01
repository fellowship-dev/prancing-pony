import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { BlockList, isIPv4 } from 'node:net'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { randomBytes } from 'node:crypto'
import { privateOrigin } from './link.ts'
import type { Packet, Response } from './wire.ts'

export type ExtraRoute = (req: IncomingMessage, res: ServerResponse, origin: string) => Promise<boolean>
type Assets = Map<string, { type: string, body: Buffer }>
type Exchange = (packet: Packet, signal: AbortSignal) => Response | Promise<Response>
export type PrivateHost = { origin: string, address: string, key: Buffer, cert: Buffer }

export async function serve(exchange: (packet: Packet) => Response | Promise<Response>) {
  const assets = new Map([['/', { type: 'text/html', body: readFileSync('room.html') }]])
  const bundle = await build({ entryPoints: ['browser.ts', 'room.css'], outdir: '.', bundle: true, write: false })
  for (const file of bundle.outputFiles) {
    const css = file.path.endsWith('.css')
    assets.set(css ? '/room.css' : '/room.js', {
      type: css ? 'text/css' : 'text/javascript', body: Buffer.from(file.contents)
    })
  }
  return loopback(assets, (packet) => {
    if (!['preview', 'join', 'read', 'post'].includes(packet.op)) throw Error('denied')
    return exchange(packet)
  }, 0)
}

export function loopback(assets: Assets, exchange: Exchange, port: number, extra?: ExtraRoute) {
  return listen(createServer(), assets, exchange, port, '127.0.0.1', undefined, extra)
}

const privateAddresses = new BlockList()
privateAddresses.addSubnet('10.0.0.0', 8)
privateAddresses.addSubnet('172.16.0.0', 12)
privateAddresses.addSubnet('192.168.0.0', 16)

export async function privately(assets: Assets, exchange: Exchange, { origin, address, key, cert }: PrivateHost, extra?: ExtraRoute) {
  const port = Number(new URL(privateOrigin(origin)).port || 443)
  if (!isIPv4(address) || !privateAddresses.check(address)) throw Error('invalid')
  return listen(createSecureServer({ key, cert }), assets, exchange, port, address, origin, extra)
}

async function listen(
  server: Server, assets: Assets, exchange: Exchange, port: number, host: string, approved?: string, extra?: ExtraRoute
) {
  server.on('request', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src data: 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
    try {
      if (req.headers.host !== authority) throw Error('denied')
      const asset = assets.get(req.url ?? '')
      if (req.method === 'GET' && asset) {
        res.setHeader('Content-Type', asset.type + '; charset=utf-8')
        if (req.url === '/agent.mjs' || req.url === '/agent.mjs.sha256')
          res.setHeader('Content-Disposition', 'attachment')
        if (!approved && (req.url === '/agents.md' || req.url === '/llms.txt'))
          res.end(asset.body.toString().replaceAll('{{ORIGIN}}', origin))
        else res.end(asset.body)
        return
      }
      if (extra && req.url !== '/relay' && await extra(req, res, origin)) return
      if (req.method !== 'POST' || req.url !== '/relay' || req.headers.origin !== origin
        || req.headers['content-type'] !== 'application/json') throw Error('denied')
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 20000) throw Error('denied')
      }
      res.setHeader('Content-Type', 'application/json')
      const action = JSON.parse(body)
      const stop = new AbortController()
      res.on('close', () => stop.abort())
      const id = randomBytes(16).toString('hex')
      const result = await exchange({ ...action, id }, stop.signal)
      if (result.id !== id) throw Error('mismatch')
      res.end(JSON.stringify(result))
    } catch {
      res.statusCode = 400
      res.end('denied')
    }
  })
  server.listen(port, host)
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('missing port')
  const origin = approved ?? 'http://' + host + ':' + address.port
  const authority = new URL(origin).host
  return { origin, server }
}
