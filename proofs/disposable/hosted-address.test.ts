import assert from 'node:assert/strict'
import test from 'node:test'
import { callerAddress } from './hosted-address.ts'

test('IPv4 and mapped IPv6 share the original IPv4 allowance', () => {
  for (const value of ['192.0.2.1', '::ffff:192.0.2.1', '0:0:0:0:0:FFFF:C000:201'])
    assert.equal(callerAddress(value), '192.0.2.1')
})

test('IPv6 changes within one /64 share an allowance, adjacent /64s differ', () => {
  for (const value of ['2001:0db8:0001:0002::1', '2001:db8:1:2:abcd::cafe'])
    assert.equal(callerAddress(value), '2001:db8:1:2::/64')
  assert.equal(callerAddress('2001:db8:1:3::1'), '2001:db8:1:3::/64')
  assert.equal(callerAddress('2001:db8::192.0.2.1'), '2001:db8:0:0::/64')
  assert.equal(callerAddress('::1'), '0:0:0:0::/64')
})

test('invalid or scoped address strings do not create a rate-limit identity', () => {
  for (const value of [null, '', 'fe80::1%eth0', '[::1]', '192.0.2.1, 192.0.2.2', '192.000.2.1'])
    assert.equal(callerAddress(value), undefined)
})
