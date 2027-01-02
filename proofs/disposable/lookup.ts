import { readFileSync } from 'node:fs'
import type { Snapshot } from './protocol.ts'

export type Role = 'A' | 'B' | 'reader'
export type Task = { step: number, input: string }
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const sender = (step: number) => step % 2 ? 'A' : 'B'

export function message({ step, input }: Task, answer: string) {
  if (!uuid.test(answer)) throw Error('invalid answer')
  return step === 13 ? 'confirm ' + input : [step, input, answer].join(' ')
}

// Each endpoint can validate its own half. Agreement needs both verdicts.
export class Lookup {
  private rows: Map<string, string>
  private missing: boolean

  constructor(role: Role, missing = false) {
    this.rows = role === 'reader' ? new Map() :
      new Map(Object.entries(JSON.parse(readFileSync('fixture-' + role + '.json', 'utf8'))))
    this.missing = missing
  }

  answer({ step, input }: Task) {
    if (step === 13) return input
    return this.missing && step === 2 ? undefined : this.rows.get(input)
  }

  inspect(lines: string[], snapshot: Snapshot, seats: Map<string, string>, role: Role) {
    if (lines.length > 13) throw Error('unexpected post')
    let input = 'INV-204'
    for (const [i, line] of lines.entries()) {
      const step = i + 1
      const task = { step, input }
      const answer = step === 13 ? input : line.split(' ')[2]
      if (seats.get(snapshot.entries[i].seat) !== sender(step) ||
          line !== message(task, answer) ||
          (role === sender(step) && answer !== this.answer(task))) throw Error('invalid step')
      input = answer
    }
    const step = lines.length + 1
    return {
      task: step <= 13 && sender(step) === role ? { step, input } : undefined,
      result: step === 14 ? input : undefined
    }
  }
}
