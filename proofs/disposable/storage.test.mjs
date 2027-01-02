import { fork } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Meter } from './storage-worker.mjs'
import { parse, FileLog, writeFrame } from './storage-file.mjs'
import { scan, verifyCosts } from './storage-check.mjs'
import { fixture, verify, rejects } from './storage-walk.mjs'
import { parity, Store } from './storage-stores.mjs'

const scratch = () => mkdtempSync(tmpdir() + '/storage-control-')

test('independent input ledger catches a missing tail even with a matching header, and a duplicate', async () => {
  const { devices, posts } = await fixture(2, 1024)
  const expected = posts.slice(0, 2)
  const reader = devices[2]
  const entries = expected.map((p, i) => ({ ...p.envelope, seat: p.auth.seat, seq: i + 1 }))
  const snapshot = { room: reader.auth.room, count: 2, entries }
  await verify(reader, snapshot, expected)
  await assert.rejects(verify(reader, { ...snapshot, count: 1, entries: entries.slice(0, 1) },
    expected), /wrong accepted count/)
  await assert.rejects(verify(reader, { ...snapshot, entries: [entries[0], { ...entries[0], seq: 2 }] },
    expected), /invalid order/)
  const substitute = { ...posts[2].envelope, seq: 2, seat: posts[2].auth.seat }
  await assert.rejects(verify(reader, { ...snapshot, entries: [entries[0], substitute] },
    expected), /wrong post/)
})

test('frame loss, truncation, duplication, bit flip and short header', async () => {
  const dir = scratch()
  const log = new FileLog(dir)
  await log.load()
  try {
    await log.append(Buffer.from('frame one'))
    await log.append(Buffer.from('frame two'))
  } finally { await log.stop() }
  const segment = readFileSync(dir + '/00000')
  assert.equal(parse([segment], 2).records.length, 2)
  assert.throws(() => parse([segment.subarray(0, -1)], 2), /lost acknowledgment/)
  assert.throws(() => parse([segment, segment]), /invalid frame/)
  assert.throws(() => parse([], 2), /lost acknowledgment/)
  assert.equal(parse([segment, Buffer.alloc(3)], 2).torn, 1)
  segment[segment.length - 1] ^= 1
  assert.throws(() => parse([segment]), /invalid frame/)
})

test('a pending or failed file sync cannot acknowledge or expose an uncommitted seat', async () => {
  const s = new Store('file', scratch(), null, Date.now)
  const { invite, devices } = await fixture(1, 1024)
  try {
    await s.open('cold')
    await s.commit('create', r => r.create(invite.admission, 'synthetic'))
    let fail
    s.log.append = () => new Promise((_, reject) => { fail = reject })
    let accepted = false
    const pending = s.commit('join', r => r.join(devices[0].ticket)).then(() => { accepted = true })
    const preview = () => s.commit('status', r => r.preview(invite.admission))
    await assert.rejects(preview(), /writer unavailable/)
    assert.equal(accepted, false)
    fail(Error('injected sync failure'))
    await assert.rejects(pending, /injected sync failure/)
    await assert.rejects(preview(), /writer unavailable/)
    await s.open('restart')
    assert.equal((await preview()).seats.length, 0)
  } finally {
    s.relay?.shutdown()
    await s.log.stop()
  }
})

test('guard mutations for an accepted refusal, SQL mismatch, secret output and missing sync', () => {
  assert.throws(() => rejects(() => 1, 'full'), /accepted full/)
  assert.throws(() => parity([{ seq: 1 }], [{ seq: 2 }]), /differs/)
  for (const content of ['marker', Buffer.from('marker')])
    assert.throws(() => scan(content, ['marker']), /private marker/)
  const sample = { count: 1, width: 1, durable: 1, occupancy: { 1: 1 }, retries: 1,
    joins: [{ received: 1 }, { received: 1 }],
    file: { writes: 6, dataSyncs: 6, directorySyncs: 2, bytes: 80, readBytes: 60 } }
  verifyCosts(sample)
  sample.file.dataSyncs--
  assert.throws(() => verifyCosts(sample), /sync count/)
  sample.occupancy[1]++
  assert.throws(() => verifyCosts(sample), /occupancy/)
})

test('workerd mismatch fails even when the local projection looks valid', async () => {
  const fake = { dispatchFetch: async () => Response.json({
    results: [{ rows: [], read: 1, written: 0 }], bytes: 0
  }) }
  const s = new Store('relay', scratch(), fake, Date.now)
  await assert.rejects(s.sql('history', [['SELECT 1 AS seq', [], [{ seq: 1 }]]]), /differs/)
})

test('partial writes finish before sync and failed sync never succeeds', () => {
  const bytes = Buffer.from('control')
  const events = []
  const write = (_, data, offset) => {
    events.push(offset)
    return Math.min(3, data.length - offset)
  }
  assert.equal(writeFrame(1, bytes, write, () => events.push('sync')), 3)
  assert.deepEqual(events, [0, 3, 6, 'sync'])
  assert.throws(() => writeFrame(1, bytes, () => 0), /incomplete frame/)
  assert.throws(() => writeFrame(1, bytes, write, () => { throw Error('fault') }), /fault/)
})

test('the SQL response waits for durable storage and fails closed when sync fails', async () => {
  const { promise, reject } = Promise.withResolvers()
  const storage = { transactionSync: fn => fn(), sql: {}, sync: () => promise }
  const meter = new Meter({ storage })
  let returned = false
  const response = meter.fetch({ json: async () => [] }).then(r => { returned = true; return r })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(returned, false)
  reject(Error('fault'))
  assert.equal((await response).status, 500)
})

test('file child syncs its directory and every record before replying or exiting', async () => {
  const dir = scratch()
  const observe = `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const sync = fs.fsyncSync, send = process.send.bind(process)
    const record = marker => fs.appendFileSync(process.argv[2] + '/trace', marker)
    fs.fsyncSync = fd => {
      const stat = fs.fstatSync(fd, { bigint: true })
      const dir = fs.statSync(process.argv[2], { bigint: true })
      const file = fs.statSync(process.argv[2] + '/' + process.argv[3], { bigint: true, throwIfNoEntry: false })
      const target = stat.isDirectory() ? dir : file
      const correct = file?.isFile() && stat.dev === target.dev && stat.ino === target.ino
      sync(fd)
      if (!correct) record('wrong target or missing segment ')
      record(stat.isDirectory() ? 'directory ' : 'synced-' + stat.size + ' ')
    }
    syncBuiltinESMExports()
    process.send = (...args) => { record('reply '); return send(...args) }
    process.on('exit', () => record('exit'))
  `
  const child = fork(new URL('./storage-file.mjs', import.meta.url), [dir, '00000'], {
    serialization: 'advanced', execArgv: ['--import', 'data:text/javascript,' + encodeURIComponent(observe)]
  })
  const exited = once(child, 'exit')
  child.send({ bytes: Buffer.from('one') })
  child.send({ bytes: Buffer.from('two'), fault: 'lost' })
  const [code] = await exited
  assert.equal(code, 71)
  assert.equal(readFileSync(dir + '/trace', 'utf8'), 'directory synced-3 reply synced-6 exit')
})
