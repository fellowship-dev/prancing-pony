import { workerData, parentPort } from 'node:worker_threads'
import { Relay } from './relay.ts'

const { db, ticket, signal } = workerData
const gate = new Int32Array(signal)
const relay = new Relay(db)
parentPort!.postMessage('ready')
if (Atomics.wait(gate, 0, 0, 5000) === 'timed-out') throw Error('race barrier failed')
try {
  relay.join(ticket)
  parentPort!.postMessage('joined')
} catch (error) {
  if (!(error instanceof Error && error.message === 'full')) throw error
  parentPort!.postMessage('full')
} finally {
  relay.shutdown()
}
