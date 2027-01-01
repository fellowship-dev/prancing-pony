import { fork } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, fsyncSync, openSync, readFileSync, readdirSync, writeSync } from 'node:fs'
import { crc32 } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const self = fileURLToPath(import.meta.url)
const header = 12

function frame(number, data) {
  const bytes = Buffer.alloc(header + data.length)
  bytes.writeUInt32BE(number)
  bytes.writeUInt32BE(data.length, 4)
  data.copy(bytes, header)
  bytes.writeUInt32BE(crc32(data), 8)
  return bytes
}

export function writeFrame(fd, bytes, write = writeSync, sync = fsyncSync) {
  let writes = 0
  for (let offset = 0; offset < bytes.length; writes++) {
    const size = write(fd, bytes, offset)
    if (!size) throw Error('incomplete frame')
    offset += size
  }
  sync(fd)
  return writes
}

// No reopening a torn tail for append. Each writer owns one new segment.
if (process.argv[1] === self) {
  const dir = process.argv[2]
  const fd = openSync(dir + '/' + process.argv[3], 'ax', 0o600)
  const parent = openSync(dir, 'r')
  fsyncSync(parent)
  closeSync(parent)
  process.on('message', ({ bytes, fault }) => {
    if (fault === 'partial') bytes = bytes.subarray(0, bytes.length - 1)
    const writes = writeFrame(fd, bytes)
    if (fault) process.exit(70 + writes)
    process.send({ writes })
  })
}

export function parse(segments, acknowledged = 0) {
  const records = []
  let torn = 0
  for (const bytes of segments) {
    let offset = 0
    while (offset < bytes.length) {
      if (bytes.length - offset < header) { torn++; break }
      const number = bytes.readUInt32BE(offset)
      const end = offset + header + bytes.readUInt32BE(offset + 4)
      if (end > bytes.length) { torn++; break }
      const data = bytes.subarray(offset + header, end)
      if (number !== records.length + 1 || crc32(data) !== bytes.readUInt32BE(offset + 8))
        throw Error('invalid frame')
      records.push(data)
      offset = end
    }
  }
  if (records.length < acknowledged) throw Error('lost acknowledgment')
  return { records, torn }
}

export class FileLog {
  constructor(dir) {
    this.dir = dir
    this.metrics = { writes: 0, dataSyncs: 0, directorySyncs: 0, bytes: 0, readBytes: 0 }
  }

  async load() {
    await this.stop()
    const segments = readdirSync(this.dir).sort().map(name => readFileSync(this.dir + '/' + name))
    this.metrics.readBytes += segments.reduce((sum, bytes) => sum + bytes.length, 0)
    const { records, torn } = parse(segments, this.acknowledged)
    this.metrics.torn = torn
    this.count = records.length
    return records
  }

  async append(data, fault) {
    if (!this.child) {
      const name = String(readdirSync(this.dir).length).padStart(5, '0')
      this.child = fork(self, [this.dir, name], { serialization: 'advanced', execArgv: [] })
      this.exit = once(this.child, 'exit')
      this.metrics.directorySyncs++
    }
    const bytes = frame(++this.count, data)
    const reply = once(this.child, 'message')
    this.child.send({ bytes, fault })
    const [result] = await Promise.race([reply, this.exit])
    if (fault) {
      if (!Number.isInteger(result) || result <= 70) throw Error('expected writer exit')
      this.child = null
    } else {
      if (!result?.writes) throw Error('writer exited')
      this.acknowledged = this.count
    }
    // A fault exit follows a complete write loop and data sync. Verify byte totals on disk.
    this.metrics.bytes += bytes.length - Number(fault === 'partial')
    this.metrics.writes += result.writes ?? (result - 70)
    this.metrics.dataSyncs++
  }

  async stop() {
    if (!this.child) return
    this.child.disconnect()
    const [code] = await this.exit
    if (code !== 0) throw Error('writer stop')
    this.child = null
  }
}
