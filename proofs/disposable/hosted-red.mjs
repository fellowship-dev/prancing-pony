import assert from 'node:assert/strict'
import { build } from 'esbuild'
const origin = 'https://red.example.workers.dev'
const result = await build({
  stdin: { contents: 'export { hostedOrigin } from "./link.ts"', resolveDir: process.cwd() },
  bundle: true, format: 'esm', write: false, logLevel: 'silent'
})
const { hostedOrigin } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
assert.equal(hostedOrigin(origin), origin)
for (const wrong of [
  'http://red.example.workers.dev', 'https://other.example.com', origin + '/',
  origin + ':443', origin + '?q=1', 'https://u@red.example.workers.dev',
  'https://RED.example.workers.dev', 'https://red.example.workers.dev.',
  'https://.example.workers.dev', 'https://red.workers.dev',
  'https://red.example.workers.dev.evil.example'
]) assert.throws(() => hostedOrigin(wrong))
