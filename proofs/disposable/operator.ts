import { request } from 'node:http'

const [, , action, value] = process.argv
const req = request({ socketPath: 'operator.sock', path: '/operate', method: 'POST' }, res => {
  res.pipe(process.stdout)
  if (res.statusCode !== 200) process.exitCode = 1
})
req.on('error', () => {
  console.error('operator unavailable')
  process.exitCode = 1
})
req.end(JSON.stringify({ action, value }))
