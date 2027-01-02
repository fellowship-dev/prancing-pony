// One relay process for limits.test.mjs. Several can share one database file.
// With "interrupt" it dies while its first creation is still uncommitted.
import { openRoom } from './serve.ts'
import { Relay } from './relay.ts'

const [, , file, mode] = process.argv
const relay = new Relay(file)
if (mode === 'interrupt') {
  relay.db.function('interrupt', () => { process.kill(process.pid, 'SIGKILL'); return 0 })
  relay.db.exec('CREATE TEMP TRIGGER interrupted AFTER INSERT ON main.creators BEGIN SELECT interrupt(); END')
}
const { server } = await openRoom(relay, 0)
console.log(server.address().port)
