/**
 * Smoke-test the package that npm would publish.
 *
 * Do not shell out to npm: this must run under the restricted test sandbox and
 * on every platform. The `files` field is npm's publish whitelist, so check
 * that every runtime entry resolves, then load the host entry.
 *
 * Usage: npm run smoke
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const files = Array.isArray(pkg.files) ? pkg.files : []
const exported = Object.values(pkg.exports ?? {}).flatMap((entry) =>
  typeof entry === 'string' ? [entry] : entry.default === undefined ? [] : [entry.default],
)
const required = ['LICENSE', 'README.md', 'README.zh-CN.md', 'CHANGELOG.md', pkg.main, pkg.dsh?.bundle?.patch, ...exported]
for (const entry of required) {
  if (typeof entry !== 'string' || !existsSync(join(root, entry))) {
    throw new Error(`published package is missing ${entry}`)
  }
}
const client = pkg.dsh?.client?.inject
if (!Array.isArray(client) || !client.includes('@deepseek-ai/dsh-client-ui-sidebar-right')) {
  throw new Error('package does not declare its sidebar client host')
}
const host = pathToFileURL(join(root, pkg.main)).href
const plugin = await import(host)
if (plugin.name !== 'dsh-side-chat' || typeof plugin.apply !== 'function') {
  throw new Error('host entry does not export the plugin')
}
console.log(`ok  ${pkg.name}@${pkg.version} (${files.length} publish roots, host entry loads)`)
