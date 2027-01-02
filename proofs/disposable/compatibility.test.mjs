import assert from 'node:assert/strict'
import { createCipheriv } from 'node:crypto'
import test from 'node:test'
import { device, replay } from './client.ts'

test('the Web Crypto client reads a fixed synthetic Node AES-GCM message', async () => {
  const room = Buffer.alloc(16, 1).toString('base64url')
  const seat = Buffer.alloc(16, 2).toString('base64url')
  const key = Buffer.alloc(32, 3)
  const iv = Buffer.alloc(12, 4)
  const text = 'One room · こんにちは'
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(JSON.stringify([room, seat])))
  const payload = Buffer.concat([cipher.update(text), cipher.final(), cipher.getAuthTag()])
  const reader = device({
    admission: { room, token: Buffer.alloc(32, 5).toString('base64url') },
    key: key.toString('base64url')
  }, 'Reader')
  const entry = { seq: 1, seat, id: iv.toString('base64url'), body: payload.toString('base64url') }
  const messages = await replay(reader, { room, count: 1, entries: [entry] })
  assert.ok(messages.length === 1 && messages[0] === text)
  await assert.rejects(replay(reader, { room, count: 1, entries: [{ ...entry, seat: room }] }))
})
