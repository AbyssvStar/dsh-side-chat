/**
 * Check that the release metadata, changelog, docs, and runtime agree.
 *
 * This deliberately does not call npm. It is cheap enough to run before every
 * tag or publish and keeps package.json, the changelog, the design scope, the
 * host entry, and the shipped client bundle from drifting apart.
 *
 * Usage: npm run release:check
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').replace(/\r\n?/g, '\n')
const design = readFileSync(join(root, 'docs', 'design.md'), 'utf8')
const readme = readFileSync(join(root, 'README.zh-CN.md'), 'utf8')
const client = readFileSync(join(root, 'lib', 'client.js'), 'utf8')

let failures = 0

const fail = (message) => {
  failures += 1
  console.error(`release:check FAIL — ${message}`)
}

if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
  fail(`package.json version is not a release version: ${String(version)}`)
}
if (!changelog.includes(`## ${version}\n`)) fail(`CHANGELOG.md has no "## ${version}" section`)
const releaseCheck = process.argv.includes('--tag')
if (releaseCheck) {
  const versionAt = changelog.indexOf(`## ${version}\n`)
  const firstSectionAt = changelog.indexOf('## ', changelog.indexOf('# Changelog') + 3)
  if (versionAt !== firstSectionAt) fail(`CHANGELOG.md ${version} section is not first`)
  if (changelog.includes('## Unreleased')) fail('CHANGELOG.md still has an Unreleased section before tagging')
}
if (!design.includes(version)) fail('docs/design.md does not mention the release version')
if (releaseCheck && !design.includes('发布候选')) fail('docs/design.md does not describe the release candidate')
if (!readme.includes('dsh plugin --profile web add')) fail('README.zh-CN.md lacks the install command')
if (!pkg.files?.includes('lib/') || !pkg.files?.includes('CHANGELOG.md')) fail('package files omit runtime/release docs')

for (const relative of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml']) {
  if (!existsSync(join(root, relative))) fail(`publish root is missing: ${relative}`)
}
const host = await import(pathToFileURL(join(root, pkg.main)).href)
if (host.name !== 'dsh-side-chat') fail(`host entry announces ${String(host.name)}`)
if (typeof host.apply !== 'function') fail('host entry does not export apply()')
if (!client.includes("'parallel.separateMode'")) fail('client bundle lacks the 0.3 separate-question control')
if (!client.includes("'parallel.carryPreferred'")) fail('client bundle lacks preferred carry')
if (!client.includes('dsh-side-chat-compare-')) fail('client bundle lacks comparison export')
if (!client.includes("'question.discuss'")) fail('client bundle lacks pending-question discussion')
if (!pkg.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-user-questions')) fail('client inject omits the pending-question UI package')

if (failures > 0) process.exit(1)

console.log(`ok  ${pkg.name}@${version} release metadata, host entry, and client features agree`)
