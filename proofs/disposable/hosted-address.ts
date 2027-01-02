import { isIP } from 'node:net'

export function callerAddress(address: string | null): string | undefined {
  if (!address || address.includes('%')) return
  const version = isIP(address)
  if (version === 4) return address
  if (version !== 6) return

  // Use the URL parser for canonical IPv6, including dotted-quad tails.
  const normalized = new URL('https://[' + address + ']').hostname.slice(1, -1)
  const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(normalized)
  if (mapped) {
    return mapped.slice(1).flatMap(word => {
      const value = Number.parseInt(word, 16)
      return [value >> 8, value & 255]
    }).join('.')
  }
  const [first, rest] = normalized.split('::')
  const head = first ? first.split(':') : []
  const tail = rest ? rest.split(':') : []
  const words = rest === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
  return words.slice(0, 4).join(':') + '::/64'
}
