/**
 * Real-browser smoke for the client half.
 *
 * Chrome runs with an isolated profile against a loopback fixture server. The
 * page loads React 18 and the shipped `lib/client.js`; no npm install or
 * network access is needed. This is deliberately separate from `npm test` so
 * library development does not require a browser installation.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (typeof WebSocket !== 'function') {
  throw new Error('npm run test:browser requires Node.js 22 or newer (global WebSocket)')
}

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const VENDOR = join(ROOT, 'test', 'vendor', 'react')
const HARNESS = join(ROOT, 'test', 'browser')
const OUTPUT = join(ROOT, '.tmp', 'browser-e2e')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

const chromeCandidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter((value) => typeof value === 'string' && value !== '')

/**
 * Find a browser executable without downloading one.
 * @returns {Promise<string>} absolute path
 */
async function findChrome() {
  for (const candidate of chromeCandidates) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // Try the next conventional installation.
    }
  }
  throw new Error('No Chrome/Edge executable found. Set CHROME_PATH for npm run test:browser.')
}

/**
 * Build the loopback fixture server.
 * @returns {{server: import('node:http').Server, reset: () => void, state: () => object}}
 */
function createFixtureServer() {
  let handoffReads = 0
  let syncReads = 0
  let mode = 'consult'
  const modes = {}
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/__test/reset' && req.method === 'POST') {
      handoffReads = 0
      syncReads = 0
      mode = 'consult'
      for (const sessionId of Object.keys(modes)) modes[sessionId] = 'consult'
      return json(res, 200, { ok: true })
    }
    if (url.pathname === '/__test/state') {
      return json(res, 200, { handoffReads, syncReads, mode, modes })
    }
    if (url.pathname === '/side-chat/mode' && req.method === 'GET') {
      const sessionId = url.searchParams.get('sessionId')
      return json(res, 200, { ok: true, sessionId, mode: modes[sessionId] ?? 'consult' })
    }
    if (url.pathname === '/side-chat/mode' && req.method === 'POST') {
      const body = await readJson(req)
      mode = body.mode === 'write' ? 'write' : 'consult'
      if (typeof body.sessionId === 'string' && body.sessionId !== '') modes[body.sessionId] = mode
      return json(res, 200, { ok: true, sessionId: body.sessionId, mode })
    }
    if (url.pathname === '/side-chat/handoff') {
      handoffReads += 1
      return json(res, 200, {
        ok: true,
        childSessionId: url.searchParams.get('child'),
        title: 'Side chat browser',
        text: handoffReads === 1 ? 'old answer' : 'browser conclusion',
        turn: handoffReads === 1 ? 1 : 2,
        truncated: false,
      })
    }
    if (url.pathname === '/side-chat/sync') {
      syncReads += 1
      return json(res, 200, {
        ok: true,
        childSessionId: url.searchParams.get('child'),
        parentSessionId: url.searchParams.get('parent'),
        forkPoint: 7,
        turns: 1,
        entries: [{ turn: 1, seq: 8, text: 'main-line progress after fork' }],
        cursor: 8,
        hasMore: false,
        text: 'main-line progress after fork',
        truncated: false,
      })
    }
    if (url.pathname === '/side-chat/context') {
      await readJson(req)
      return json(res, 200, { ok: true, sessionId: 'session-main' })
    }

    const file = fileFor(url.pathname)
    if (file === undefined) return json(res, 404, { ok: false, error: 'not found' })
    try {
      const body = await readFile(file)
      res.statusCode = 200
      res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream')
      res.setHeader('Cache-Control', 'no-store')
      res.end(body)
    } catch (error) {
      return json(res, 500, { ok: false, error: String(error) })
    }
  })
  return {
    server,
    reset() {
      handoffReads = 0
      syncReads = 0
      mode = 'consult'
      for (const sessionId of Object.keys(modes)) modes[sessionId] = 'consult'
    },
    state() {
      return { handoffReads, syncReads, mode, modes }
    },
  }
}

/**
 * Map fixture paths to files in the repository.
 * @param {string} pathname - request path.
 * @returns {string | undefined} file path.
 */
function fileFor(pathname) {
  if (pathname === '/' || pathname === '/index.html') return join(HARNESS, 'harness.html')
  if (pathname === '/harness.js') return join(HARNESS, 'harness.js')
  if (pathname === '/client.js') return join(ROOT, 'lib', 'client.js')
  if (pathname === '/vendor/react/react.production.min.js') {
    return join(VENDOR, 'react.production.min.js')
  }
  if (pathname === '/vendor/react/react-dom.production.min.js') {
    return join(VENDOR, 'react-dom.production.min.js')
  }
  return undefined
}

/**
 * Send a JSON fixture response.
 * @param {import('node:http').ServerResponse} res - response.
 * @param {number} status - status code.
 * @param {object} body - JSON body.
 */
function json(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

/**
 * Read and parse a JSON request.
 * @param {import('node:http').IncomingMessage} req - request.
 * @returns {Promise<object>} body.
 */
async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/**
 * Wait for the browser's DevTools endpoint printed on stderr.
 * @param {import('node:child_process').ChildProcessWithoutNullStreams} child - Chrome process.
 * @returns {Promise<string>} browser websocket URL.
 */
function waitForDevTools(child) {
  return new Promise((resolveUrl, reject) => {
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`Chrome did not expose DevTools:\n${stderr}`)), 15000)
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match !== null) {
        clearTimeout(timer)
        resolveUrl(match[1])
      }
    })
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Chrome exited before DevTools was ready (${code}):\n${stderr}`))
    })
  })
}

/**
 * Minimal Chrome DevTools Protocol client.
 * @param {string} url - page websocket URL.
 * @returns {Promise<{send: Function, close: Function, errors: string[]}>} client.
 */
async function connectCdp(url) {
  const socket = new WebSocket(url)
  const pending = new Map()
  const errors = []
  let nextId = 0
  await new Promise((resolveOpen, reject) => {
    socket.addEventListener('open', resolveOpen, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.id !== undefined) {
      const waiter = pending.get(message.id)
      if (waiter === undefined) return
      pending.delete(message.id)
      if (message.error !== undefined) waiter.reject(new Error(message.error.message))
      else waiter.resolve(message.result)
      return
    }
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails
      const description = details?.exception?.description
      errors.push(typeof description === 'string' ? description : details?.text ?? 'unknown page exception')
    }
  })
  return {
    errors,
    send(method, params = {}) {
      const id = ++nextId
      socket.send(JSON.stringify({ id, method, params }))
      return new Promise((resolveSend, reject) => {
        pending.set(id, { resolve: resolveSend, reject })
      })
    },
    close() {
      socket.close()
    },
  }
}

/**
 * Open a page target from the browser endpoint.
 * @param {string} browserWs - browser DevTools websocket URL.
 * @returns {Promise<string>} page websocket URL.
 */
async function pageWebSocket(browserWs) {
  const parsed = new URL(browserWs)
  const base = `http://${parsed.host}`
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const targets = await fetch(`${base}/json/list`).then((response) => response.json())
    const page = targets.find((target) => target.type === 'page')
    if (page?.webSocketDebuggerUrl !== undefined) return page.webSocketDebuggerUrl
    await new Promise((resolveWait) => setTimeout(resolveWait, 50))
  }
  throw new Error('Chrome did not create a page target')
}

/**
 * Evaluate one expression in the page.
 * @param {object} cdp - DevTools client.
 * @param {string} expression - JavaScript expression.
 * @param {boolean} awaitPromise - whether to await it.
 * @returns {Promise<any>} remote result.
 */
async function evaluate(cdp, expression, awaitPromise = false) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
  })
  if (result.exceptionDetails !== undefined) {
    throw new Error(result.exceptionDetails.text)
  }
  return result.result?.value
}

/**
 * Wait until one harness entry point exists.
 * @param {object} cdp - DevTools client.
 * @param {string} runner - global function name to wait for.
 * @returns {Promise<void>}
 */
async function waitForRunner(cdp, runner, previousLoad) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    let state
    try {
      state = await evaluate(cdp, `({
        ready: document.readyState,
        hasRunner: typeof window[${JSON.stringify(runner)}] === 'function',
        loadId: window.__sideChatHarnessLoadId ?? null,
        startupError: window.__sideChatE2EStartupError ?? null,
      })`)
    } catch {
      // A reload briefly destroys the execution context.
      state = undefined
    }
    if (state?.startupError !== null && state?.startupError !== undefined) throw new Error(state.startupError)
    if (state?.ready === 'complete' && state?.hasRunner === true && state?.loadId !== previousLoad) return
    await new Promise((resolveWait) => setTimeout(resolveWait, 50))
  }
  throw new Error(`browser harness did not become ready: ${runner}`)
}

/**
 * Run the first page test.
 * @param {object} cdp - DevTools client.
 * @returns {Promise<object>} page test result.
 */
async function runPage(cdp) {
  await waitForRunner(cdp, '__runSideChatE2E')
  return evaluate(cdp, 'window.__runSideChatE2E()', true)
}

/**
 * Reload the page, then wait until the rebuilt plugin exposes its reload test.
 * @param {object} cdp - DevTools client.
 * @returns {Promise<void>}
 */
async function reloadPage(cdp) {
  const previousLoad = await evaluate(cdp, 'window.__sideChatHarnessLoadId')
  await cdp.send('Page.reload', { ignoreCache: true })
  await waitForRunner(cdp, '__runSideChatReloadE2E', previousLoad)
}

/**
 * Save a screenshot after failure.
 * @param {object} cdp - DevTools client.
 */
async function captureFailure(cdp) {
  await mkdir(join(ROOT, '.tmp'), { recursive: true })
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(`${OUTPUT}.png`, Buffer.from(shot.data, 'base64'))
}

async function main() {
  const chrome = await findChrome()
  const fixture = createFixtureServer()
  await new Promise((resolveListen) => fixture.server.listen(0, '127.0.0.1', resolveListen))
  const address = fixture.server.address()
  assert.ok(address !== null && typeof address === 'object')
  const url = `http://127.0.0.1:${address.port}/`
  const profile = await mkdtemp(join(tmpdir(), 'dsh-side-chat-e2e-'))
  const child = spawn(chrome, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-allow-origins=*',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    url,
  ], {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  })

  let cdp
  try {
    const browserWs = await waitForDevTools(child)
    cdp = await connectCdp(await pageWebSocket(browserWs))
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    const result = await runPage(cdp)
    assert.equal(result.mode, 'consult')
    assert.equal(result.fork.length, 1)
    assert.equal(result.openResource.length, 1)
    assert.equal(result.drafts, 2)
    assert.equal(result.submits, 1)
    assert.equal(cdp.errors.length, 0, cdp.errors.join('\n'))
    await reloadPage(cdp)
    const reloaded = await evaluate(cdp, 'window.__runSideChatReloadE2E()', true)

    assert.equal(reloaded.mode, 'carry')
    assert.equal(reloaded.drafts, 1)
    assert.equal(reloaded.submits, 1)
    const badge = await evaluate(cdp, 'window.__runSideChatBadgeE2E()', true)
    assert.equal(badge.count, 1)
    assert.deepEqual(badge.focus, ['tab-child'])
    assert.equal(badge.openResource, 0)
    const sidebar = await evaluate(cdp, 'window.__runSideChatSidebarE2E()', true)
    assert.equal(sidebar.fork, 2)
    assert.equal(sidebar.compare, true)
    assert.equal(sidebar.create, 1)
    assert.equal(sidebar.openResource, 4)
    assert.deepEqual(sidebar.focus, ['tab-secondary'])
    assert.equal(sidebar.drafts, 1)
    assert.equal(sidebar.archive.length, 1)
    assert.equal(sidebar.archive[0].sessionId, 'session-child-browser')
    assert.equal(sidebar.archive[0].options.stopActivity, true)
    assert.equal(cdp.errors.length, 0, cdp.errors.join('\n'))
    const question = await evaluate(cdp, 'window.__runSideChatQuestionE2E()', true)
    assert.deepEqual(question, { fork: 1, drafts: 1, focus: 1 })
    assert.equal(cdp.errors.length, 0, cdp.errors.join('\n'))
    const parallel = await evaluate(cdp, 'window.__runSideChatParallelE2E()', true)
    // Ask-both contributes two turns; the reviewed preferred carry adds its
    // own summary turn. No additional prompt may come from preview or draft.
    assert.equal(parallel.prompts, 3)
    assert.deepEqual(parallel.targets, [parallel.first, parallel.second])
    assert.equal(parallel.state, 'separate-done')
    assert.equal(parallel.preferred, parallel.second)
    assert.equal(parallel.preferenceState, '')
    assert.deepEqual(parallel.modelSelection, {
      sessionId: parallel.first,
      selection: { provider: 'provider-a', model: 'model-b' },
    })
    assert.equal(parallel.modelState, 'done')
    assert.equal(parallel.exportState, 'done')
    assert.equal(parallel.preferredCarryState, 'done')
    assert.equal(parallel.preferredCarryDrafts, 1)
    assert.equal(parallel.preferredCarrySubmits, 0)
    assert.equal(parallel.exportFilename, 'dsh-side-chat-compare-session-main-latest.md')
    assert.match(parallel.exportedMarkdown, /old answer/)
    assert.match(parallel.exportedMarkdown, /browser conclusion/)
    assert.match(parallel.exportedMarkdown, /parallel\.exportPreferred/)
    await reloadPage(cdp)
    const restored = await evaluate(cdp, 'window.__runSideChatParallelReloadE2E()', true)
    assert.equal(restored.preferred, '')
    assert.equal(restored.prompts, 0)
    assert.equal(cdp.errors.length, 0, cdp.errors.join('\n'))
    console.log('ok  browser harness: guide entries, selection, close lifecycle, and parallel send passed in Chrome')
  } catch (error) {
    if (cdp !== undefined) {
      await captureFailure(cdp).catch(() => {})
    }
    console.error('browser harness page errors:', cdp?.errors ?? [])
    throw error
  } finally {
    if (cdp !== undefined) {
      await cdp.send('Browser.close').catch(() => {})
      cdp.close()
    }
    if (!child.killed && child.exitCode === null) child.kill()
    await new Promise((resolveClose) => fixture.server.close(resolveClose))
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await rm(profile, { recursive: true, force: true })
        break
      } catch (error) {
        if (attempt === 19) {
          console.warn(`browser harness: temporary profile cleanup deferred: ${error instanceof Error ? error.message : String(error)}`)
          break
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 100))
      }
    }
  }
}

await main()



