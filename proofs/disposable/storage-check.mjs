import { check } from './storage-stores.mjs'

export function scan(data, secrets) {
  for (const secret of secrets) check(!data.includes(secret), 'private marker')
}

// This cross-check uses the submitted workload, independently of either cursor
// totals or room counters. An unexpected meter value calls for investigation.
export function verifyCosts(report) {
  const { kind, occupancy, count, width, cost, file, joins, retries, durable } = report
  const groups = Math.ceil(count / width)
  check(occupancy[width] === groups && Object.keys(occupancy).length === 1, 'wrong occupancy')
  check(durable === count && joins.length === 2 && joins.every(j => j.received === count), 'history')
  check(retries === Math.ceil(count / 10), 'retry coverage')
  const frames = groups + 5 // create, two original seats and two late seats
  if (file) {
    check(file.dataSyncs === frames && file.directorySyncs === 2 && file.writes >= frames, 'sync count')
    check(!file.torn && file.readBytes > 0 && file.readBytes < file.bytes, 'recovery bytes')
    return
  }
  const relay = kind === 'relay'
  if (relay) {
    check(cost.retry.read > 0 && cost.history.read >= 2 * count, 'missing reads')
    for (const key of ['retry', 'status', 'conflict', 'full', 'impostor', 'reconnect', 'history'])
      check(cost[key].written === 0, 'unexpected write')
  } else check(cost.restartRead.read >= groups + 3, 'missing hydration')
  const writes = Object.values(cost).reduce((total, entry) => total + entry.written, 0)
  check(writes - cost.cold.written - cost.cleanup.written ===
    (relay ? 4 * count + 16 : frames), 'durable writes')
  check(cost.cleanup.written === (relay ? count + 6 : frames), 'cleanup')
}
