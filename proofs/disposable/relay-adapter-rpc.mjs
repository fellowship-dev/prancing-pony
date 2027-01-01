import { parentPort, workerData } from 'node:worker_threads'

const state = new Int32Array(workerData.state)
const output = new Uint8Array(workerData.output)
parentPort.on('message', async ({ url, body }) => {
  try {
    const response = await fetch(url, {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(5_000)
    })
    if (!response.ok) throw Error('test proxy refused request')
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > output.length) throw Error('test proxy response too large')
    output.set(bytes)
    Atomics.store(state, 1, bytes.length)
    Atomics.store(state, 0, 1)
  } catch {
    Atomics.store(state, 0, -1)
  } finally { Atomics.notify(state, 0) }
})
