import { rehearsalFetch } from './walk-transport.mjs'

// Loaded by the downloaded agent's child process before it imports the CLI.
const rawFetch = globalThis.fetch
const origin = process.env.WALK_ORIGIN
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.origin !== origin || url.hash) throw Error('unexpected agent request')
  const headers = [...request.headers]
  const body = request.body ? await request.text() : undefined
  await new Promise((resolve, reject) => process.send({ url: request.url, headers, body }, error =>
    error ? reject(error) : resolve()))
  const options = { method: request.method, headers, body, redirect: 'error', signal: request.signal }
  return process.env.WALK_LOCAL ? rehearsalFetch(process.env.WALK_LOCAL, request.url, options) :
    rawFetch(request.url, options)
}
