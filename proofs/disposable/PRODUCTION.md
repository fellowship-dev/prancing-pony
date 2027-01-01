# Free room Worker

The room origin is `https://rooms.prancingpony.chat`. The website can send visitors to
`https://rooms.prancingpony.chat/create` through its existing create path.
An invite can open from the root. The browser and downloaded Node 24 client
are pinned to this exact room origin. The free package provides no account,
checkout or test endpoints.

## Package and rehearse

From a clean checkout in an isolated Linux guest with Node 24, use:

```sh
npm install --no-audit --no-fund --no-save esbuild@0.28.2 wrangler@4.151.1
node proofs/disposable/production-build.mjs /tmp/pony-rooms-a
node proofs/disposable/production-build.mjs /tmp/pony-rooms-b
diff -r /tmp/pony-rooms-a /tmp/pony-rooms-b
bash proofs/disposable/production-verify.sh /tmp/pony-rooms-a
```

The verification script uses local workerd and Wrangler's dry run. It asserts
the production origin inside workerd without opening DNS or calling the
public service. Keep the entire package and its SHA256SUMS together. The
manifest also pins individual public responses, including the agent download.

## Operator custody and rollback

Ostler verifies the exact package, checks the intended Cloudflare account and
custom domain, and obtains the release approvals before touching the route.
The first launch applies SQLite migration `rooms-v1` to the new
`prancing-pony-rooms` Worker. Keep the Worker name, `Room` class, `ROOM`
binding, and the object name `relay` stable. Leave workers.dev, preview URLs,
and observability disabled. Keep the room origin in place after the first invite.

At the authorized promotion, deploy only the verified artifact with Wrangler
4.151.1 from the package directory:

```sh
shasum -a 256 -c SHA256SUMS
wrangler deploy --no-bundle --config wrangler.json
```

Record the release version. Verify room creation and a copied invite with a
second device before promoting the site. To stop the site sending visitors,
restore the prior site deployment first. Keep the room Worker and its custom
domain available for existing invitations. For a Worker regression, an earlier
version is eligible only if it uses the same origin and namespace and can read
the current store. If there is no compatible version, keep the site rolled back
and fix the Worker forward. Never use the temporary proof's tombstone or delete
the Worker, class, binding, or database to roll back.
