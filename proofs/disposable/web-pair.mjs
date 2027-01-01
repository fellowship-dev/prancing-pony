// Two private Chromium machines. Pipe only between authenticated forwards,
// as in pipe.sh. The guest sees only the copied invite and the room origin.
// A relay request may be a long poll, so allow concurrent transfers.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomInt } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { expectPeer, meetPeer, wrap, unseal } from './courier.mjs'

const host = process.argv[2] === 'host'
if (!host && process.argv[2] !== 'guest') throw Error('host or guest')
console.log('Surface | access\nLoopback website and room, private CLI test pipe | write-allowed-test\nOther hosts | blocked')
const site = 'http://localhost:3097', origin = 'http://127.0.0.1:8787'
const browser = await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']})
const context = await browser.newContext({viewport:{width:host?1440:390,height:900},
  serviceWorkers:'block',permissions:['clipboard-read','clipboard-write']})
let failed = false, done = false, phase = 'start', requests = 0
const check = ok => { if (!ok) throw Error('check') }
await context.route('**/*', route => {
  const url = new URL(route.request().url())
  if (url.origin === origin || (host && url.origin === site)) return route.continue()
  failed = true
  return route.abort()
})
const page = await context.newPage()
page.setDefaultTimeout(90000)
page.on('pageerror',()=>{ failed=true })
const click = name => page.getByRole('button',{name,exact:true}).click()
async function send(text) {
  await page.locator('#text').fill(text)
  await page.locator('#send').click()
  await page.getByText(text,{exact:true}).waitFor()
}
const queue = [], waiting = new Map()
let seq = 0, server, parcel
const incoming = Promise.withResolvers()
async function contents(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString()
}
function pass(path,body) {
  return new Promise(resolve => {
    const id = ++seq
    waiting.set(id,resolve)
    queue.push({id,path,body})
  })
}
async function run() {
  if (host) {
    const { subscriptionRoom } = await import('./billing.ts')
    const { fakeStripe } = await import('./stripe-fixture.ts')
    server = await subscriptionRoom(':memory:',8787,fakeStripe().config)
    phase = 'pair'
    const agreement = await expectPeer('127.0.0.1',9494,'127.0.0.1')
    phase = 'root'
    await page.goto(site + '/')
    await page.getByRole('link',{ name:'Create room',exact:true }).first().click()
    await click('Create room')
    await click('Copy invite')
    await page.getByText(/Invite copied/).waitFor()
    const invite = await page.evaluate(()=>navigator.clipboard.readText())
    check(invite.startsWith(origin + '/#'))
    const n=randomInt(100,900)
    await send('How many is ' + n + ' plus seven?')
    parcel = wrap(agreement,invite)
    phase = 'reply'
    await page.getByText('I make it ' + (n+7) + '.', {exact:true}).waitFor()
    await send('Agreed on ' + (n+7) + '.')
  } else {
    phase = 'pair'
    const peer = createServer(async(req,res)=>res.end((await pass('pair',await contents(req))).body))
    peer.listen(9494,'127.0.0.1')
    await once(peer,'listening')
    const agreement = await meetPeer('http://127.0.0.1:9494')
    peer.close()
    const proxy = createServer(async(req,res)=>{
      const reply = await pass(req.url,await contents(req))
      res.writeHead(reply.status,reply.headers)
      res.end(Buffer.from(reply.body,'base64'))
    })
    proxy.listen(8787,'127.0.0.1')
    await once(proxy,'listening')
    phase = 'invite'
    const invite = unseal(agreement.key,JSON.parse(await incoming.promise).parcel)
    check(invite.startsWith(origin + '/#'))
    await page.goto(invite)
    phase = 'join'
    await click('Join room')
    const question = await page.getByText(/^How many is \d+ plus seven\?$/).innerText()
    const answer = Number(question.match(/\d+/)[0]) + 7
    phase = 'send'
    await send('I make it ' + answer + '.')
    phase = 'confirm'
    await page.getByText('Agreed on ' + answer + '.', {exact:true}).waitFor()
    check(await page.locator('#log .msg').count() === 3)
  }
  phase = 'complete'
  done = true
}
const control = createServer(async(req,res)=>{
  try {
    if (req.url === '/status') return res.end(JSON.stringify({host,phase,failed,done,requests,ready:!!parcel}))
    check(req.method === 'POST')
    if (host && req.url === '/invite' && parcel) { res.end(parcel); parcel=undefined; return }
    if (!host && req.url === '/invite') { incoming.resolve(await contents(req)); return res.end() }
    if (!host && req.url === '/next') {
      for (let i=0; i<40 && !queue.length && !failed && !done; i++) await delay(25)
      return res.end(JSON.stringify(queue.shift() || {}))
    }
    const packet = JSON.parse(await contents(req))
    if (!packet.id) return res.end('{}')
    if (!host && req.url === '/accept') {
      waiting.get(packet.id)?.(packet)
      waiting.delete(packet.id)
      requests++
      return res.end()
    }
    check(host && req.url === '/rpc')
    const { id,path,body } = packet
    if (path === 'pair') {
      const peer = await fetch('http://127.0.0.1:9494',{method:'POST',body})
      return res.end(JSON.stringify({id,body:await peer.text()}))
    }
    check(/^\/(?:relay|open\.js|chat\.(?:js|css)|app\/vendor\/[a-z0-9/-]+\.woff2)?$/.test(path))
    const response = await fetch(origin+path, path === '/relay' ? {
      method:'POST',body,headers:{Origin:origin,'Content-Type':'application/json'}
    } : {})
    const headers = Object.fromEntries(response.headers)
    delete headers.connection
    delete headers['keep-alive']
    delete headers['transfer-encoding']
    requests++
    return res.end(JSON.stringify({id,status:response.status,headers,body:Buffer.from(await response.arrayBuffer()).toString('base64')}))
  } catch { failed=true; res.writeHead(400).end() }
})
control.listen(3000,'0.0.0.0')
await once(control,'listening')
void run().catch(()=>{ failed=true })
setTimeout(()=>process.exit(done && !failed ? 0 : 1),240000)
