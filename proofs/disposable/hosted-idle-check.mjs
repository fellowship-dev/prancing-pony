import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Miniflare } from 'miniflare'
import { device, invitation, seal } from './client.ts'

// Close one room, keep one open, then send nothing for over a minute. Reads the
// stored rows afterwards: only an alarm can have removed the closed room.
const [, , origin, root] = process.argv
const config = JSON.parse(await readFile(resolve(root, 'wrangler.json')))
const directory = await mkdtemp(join(tmpdir(), 'pony-idle-'))
const mf = new Miniflare({
  telemetry: { enabled: false }, resourcePersistencePath: directory,
  workers: [{ config: {
    name: config.name, compatibilityDate: config.compatibility_date, compatibilityFlags: ['nodejs_compat'],
    manifest: { mainModule: 'entry.mjs', modules: { 'entry.mjs': { type: 'esm', contents: await readFile(resolve(root, config.main), 'utf8') } } },
    env: { ROOM: { type: 'durable-object', worker: config.name, exportName: 'Room' }, ASSETS: { type: 'assets' } },
    exports: config.exports,
    assets: { directory: resolve(root, 'assets'), hasUserWorker: true, runWorkerFirst: true, htmlHandling: 'none', notFoundHandling: 'none' }
  }, dev: { stripCfConnectingIp: false } }]
})
async function send(packet) {
  const response = await mf.dispatchFetch(origin + '/relay', { method: 'POST', body: JSON.stringify(packet),
    headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.7' } })
  assert.equal(response.status, 200, packet.op)
  assert.equal((await response.json()).error, undefined, packet.op)
}
async function room(name) {
  const invite = invitation()
  const seat = device(invite, name)
  const bearer = randomBytes(32).toString('base64url')
  await send({ op: 'create', admission: invite.admission, bearer })
  await send({ op: 'join', ticket: seat.ticket })
  await send({ op: 'post', auth: seat.auth, envelope: await seal(seat, 'synthetic') })
  return { room: invite.admission.room, bearer }
}
let found
try {
  const ended = await room('Ada')
  const open = await room('Elm')
  await send({ op: 'close', creator: ended })
  await new Promise(done => setTimeout(done, 75_000))
  await mf.dispose()
  for (const entry of await readdir(directory, { recursive: true })) {
    if (!entry.endsWith('.sqlite')) continue
    const db = new DatabaseSync(join(directory, entry), { readOnly: true })
    try {
      const count = (table, id) => db.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE room=?').get(id).n
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='posts'").get())
        found = [ended.room, open.room].map(id => ['posts', 'seats', 'creators'].map(table => count(table, id)))
    } finally { db.close() }
  }
} finally { await rm(directory, { recursive: true, force: true }) }
console.log('Rows left, closed room then open room: ' + JSON.stringify(found))
assert.deepEqual(found, [[0, 0, 0], [1, 1, 1]])
console.log('With no request, the closed room was emptied and the open one kept')
