import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { Conversation, fromLink, reserve } from './conversation.ts'
import { Relay } from './relay.ts'
import { openRoom } from './serve.ts'

const root = mkdtempSync(join(tmpdir(), 'idle-'))
const relay = new Relay(':memory:')
const { origin, server } = await openRoom(relay, 0)
const cli = join(root, 'agent.mjs')
writeFileSync(cli, Buffer.from(await (await fetch(origin + '/agent.mjs')).arrayBuffer()))
let turns = 0
let waits = 0
let idle = 0
let requests = 0
let activeMs = 0
let ready = Promise.withResolvers<void>()
const idlePoll = Promise.withResolvers<void>()
server.prependListener('request', (req, res) => {
  if (req.headers['user-agent'] !== 'node' || req.method !== 'POST') return
  requests++
  let body = ''
  req.on('data', data => { body += data })
  req.on('end', () => {
    const call = JSON.parse(body)
    if (call.op !== 'watch') return
    const start = performance.now()
    res.on('finish', () => {
      const elapsed = performance.now() - start
      activeMs += elapsed
      if (elapsed >= 29900) idle++
    })
    ready.resolve()
    if (++waits === 3) idlePoll.resolve()
  })
})
async function run(args: string[], input = '') {
  const child = spawn(process.execPath, [cli, ...args], { cwd: root })
  child.stdin.end(input)
  let out = ''
  child.stdout.on('data', bytes => { out += bytes })
  if (await new Promise(resolve => child.once('close', resolve))) throw Error('command')
  return JSON.parse(out)
}

async function listen() {
  for (let i = 1; i <= 2; i++) {
    const result = await run(['wait', '45'])
    if (result.messages.length !== 1 || result.messages[0].text !== 'Question ' + i) throw Error('unexpected question')
    turns++
    await run(['send'], 'Answer ' + i)
  }
}

async function walk() {
  await run(['create', origin, 'Ash', 'invite'])
  const { invite } = await fromLink(readFileSync(join(root, 'invite'), 'utf8').trim())
  const person = reserve('Fern', invite)
  const client = new Conversation(origin)
  await client.join(person)
  const listener = listen()
  await ready.promise
  ready = Promise.withResolvers<void>()
  async function ask(i: number) {
    const started = performance.now()
    await client.queue(person, 'Question ' + i)
    await client.post(person)
    delete person.pending
    return started
  }
  await ask(1)
  await ready.promise
  const before = requests
  await idlePoll.promise
  if (turns !== 1 || idle !== 1) throw Error('empty poll invoked agent')
  const duringIdle = requests - before
  const started = await ask(2)
  await listener
  const { messages } = await client.read(person)
  if (Number(turns) !== 2 || messages.length !== 4 || messages.at(-1)?.text !== 'Answer 2') throw Error('wrong count')
  console.log(JSON.stringify({
    requests, waits, emptyPolls: idle, requestsDuringIdle: duringIdle,
    connectedMs: Math.round(activeMs), followUpMs: Math.round(performance.now() - started),
    scriptedAnswers: turns, modelTurns: 0, manualForwards: 0, restarts: 0
  }))
}
try { await walk() }
catch { console.error('Idle check failed'); process.exitCode = 1 }
finally { server.close(); relay.shutdown() }
