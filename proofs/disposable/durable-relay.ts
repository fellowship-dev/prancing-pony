import { Relay } from './relay.ts'
import { DatabaseSync, withStorage, type Storage } from './durable-sqlite.ts'

// The subclass owns the Durable Object transaction before Relay's constructor
// runs migrations and for every subsequent use of the same boundary.
type RelayInternals = {
  db: DatabaseSync
  transaction<T>(run: (now: number) => T): T
}
const RelayConstructor = Relay as unknown as new (path: string, now: () => number) => RelayInternals
class DurableRelay extends RelayConstructor {
  transaction<T>(run: (now: number) => T): T {
    return this.db.transaction(() => super.transaction(run))
  }
}

export function durableRelay(storage: Storage, now = Date.now): Relay {
  const relay = withStorage(storage, () => new DurableRelay(':durable:', now)) as unknown as Relay
  // An evicted Durable Object cannot run a recurring timer.
  relay.shutdown()
  return relay
}

export function sweepRelay(relay: Relay) {
  (relay as unknown as { forget(): void }).forget()
}
