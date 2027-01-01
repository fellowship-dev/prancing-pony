import { registerHooks } from 'node:module'

// Change just the isolated transport driver's relay constructor. Its clients,
// driver, HTTP server and request sequence are the original fixture.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './relay.ts' && context.parentURL?.endsWith('/driver.ts'))
      return next(new URL('./relay-test-store.ts', import.meta.url).href, context)
    return next(specifier, context)
  }
})
