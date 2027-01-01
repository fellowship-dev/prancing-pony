import { request } from 'node:http'

// In rehearsal only, each isolated network namespace has a private socket
// to the workerd ingress. The hosted run uses ordinary HTTPS.
export function rehearsalFetch(socketPath, url, { method, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const req = request({
      socketPath, path: target.pathname + target.search, method,
      headers: Object.fromEntries(new Headers(headers)), signal
    }, async response => {
      try {
        const chunks = []
        for await (const chunk of response) chunks.push(chunk)
        const bytes = chunks.length ? Buffer.concat(chunks) : null
        resolve(new Response(bytes, { status: response.statusCode, headers: response.headers }))
      } catch (error) { reject(error) }
    })
    req.on('error', reject)
    req.end(body)
  })
}
