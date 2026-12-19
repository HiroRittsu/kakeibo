import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const sourcePath = process.argv[2] ?? new URL('../dist/sw.js', import.meta.url)
let denylist
const define = (_, register) => register({
  clientsClaim() {},
  precacheAndRoute() {},
  cleanupOutdatedCaches() {},
  createHandlerBoundToURL() {},
  registerRoute() {},
  NavigationRoute: class {
    constructor(_handler, options) {
      denylist = options.denylist
    }
  },
})
runInNewContext(readFileSync(sourcePath, 'utf8'), { self: { define, skipWaiting() {} }, define })
assert.ok(Array.isArray(denylist), 'The built service worker must register a navigation denylist')

const excluded = (url) => denylist.some((pattern) => pattern.test(url))
for (const url of [
  '/oauth/mcp-dummy/authorize',
  '/oauth/mcp-dummy/authorize?client_id=fixture',
  '/oauth/mcp-dummy/authorize?continue=fixture',
  '/oauth/mcp-dummy/token',
  '/mcp',
  '/.well-known/oauth-authorization-server',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/auth/google/start?next=fixture',
  '/auth/google/callback?state=fixture',
]) assert.ok(excluded(url), url + ' must reach the server instead of the cached home page')

for (const url of ['/', '/?mode=mobile', '/monthly', '/oauth-example']) {
  assert.equal(excluded(url), false, url + ' should keep the existing app fallback')
}
console.log('The built service worker leaves OAuth and MCP navigation to the server')
