import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

test('the README, handbook and full room guide follow the owned source', () => {
  execFileSync(process.execPath, ['proofs/disposable/guide-sync.mjs', '--check-room'], { stdio: 'pipe' })
})
