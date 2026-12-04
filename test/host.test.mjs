/**
 * Contract tests for both host routes — reading a side chat's answer, and
 * queueing a note on the main line's context — plus the log scan behind them.
 *
 * These routes are the only things a browser cannot do for itself, so they are
 * worth pinning: which verb, which path, which failures, and what a stored log
 * has to look like before we hand its prose to the composer.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { apply, lastAnswer, mainProgress, name } from '../lib/index.js'

/**
 * Build a host context whose webserver records what got registered.
 * @returns {{ ctx: object, routes: object[] }} fake context plus registered routes.
 */
function withWebServer() {
  const routes = []
  const ctx = {
    get(serviceName) {
      if (serviceName === 'webServer') {
        return {
          register(route) {
            routes.push(route)
            return () => {}
          },
        }
      }
      return undefined
    },
    effect(factory) {
      return factory()
    },
    inject(dependencies, body) {
      assert.deepEqual(dependencies, ['webServer'])
      return body(ctx)
    },
  }
  return { ctx, routes }
}

/**
 * A response object that remembers what the handler wrote.
 * @returns {object} writable response double.
 */
function createResponse() {
  const response = {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value
    },
    end(chunk) {
      this.body = String(chunk ?? '')
    },
  }
  return response
}

/**
 * Drive one registered route once.
 * @param {{ routes: object[], ctx: object }} harness - context with its routes.
 * @param {{ method?: string, url: string, body?: string, path?: string, headers?: object }} request - what the browser sends.
 * @returns {Promise<{ status: number, json: any, headers: object }>} the reply.
 */
async function call(harness, request) {
  apply(harness.ctx)
  const path = request.path ?? '/side-chat/handoff'
  const route = harness.routes.find((candidate) => candidate.path === path)
  assert.ok(route, `the ${path} route should be registered`)
  const response = createResponse()
  const base = {
    method: request.method ?? 'GET',
    url: request.url,
    headers: Object.assign({ host: '127.0.0.1:3080' }, request.headers),
  }
  const req = request.body === undefined
    ? base
    : Object.assign(Readable.from([Buffer.from(request.body, 'utf8')]), base)
  await route.handler(req, response)
  // The route hands off to an async handler without returning it; let it settle.
  for (let ticks = 0; ticks < 50 && response.body === ''; ticks += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  return { status: response.statusCode, json: JSON.parse(response.body), headers: response.headers }
}

/**
 * A stored session log with one assistant answer.
 * @param {string} text - answer prose.
 * @param {number} turn - turn index.
 * @returns {object[]} log events.
 */
function logWith(text, turn) {
  return [
    { seq: 0, type: 'turn/start', data: { turn } },
    {
      seq: 1,
      type: 'assistant/message',
      data: {
        turn,
        step: 0,
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: '' },
            { type: 'text', text },
          ],
        },
      },
    },
    { seq: 2, type: 'turn/end', data: { turn } },
  ]
}

test('registers both exact routes, and only when a webserver exists', () => {
  const bare = withWebServer()
  apply({
    get: () => undefined,
    effect: (factory) => factory(),
    inject(_dependencies, body) {
      return body({ get: () => undefined, effect: (factory) => factory() })
    },
  })
  assert.equal(bare.routes.length, 0)

  apply(bare.ctx)
  assert.deepEqual(
    bare.routes.map((route) => [route.kind, route.path, typeof route.handler]),
    [
      ['exact', '/side-chat/handoff', 'function'],
      ['exact', '/side-chat/context', 'function'],
      ['exact', '/side-chat/mode', 'function'],
      ['exact', '/side-chat/sync', 'function'],
    ],
  )
})

test('registers the routes when the webserver shows up late', () => {
  // The plugin body may run before the webserver's own fiber is active, which
  // is exactly how the first release shipped without any routes at all.
  const routes = []
  let pending
  apply({
    get: () => undefined,
    effect: (factory) => factory(),
    inject(_dependencies, body) {
      pending = body
      return () => {}
    },
  })
  assert.equal(routes.length, 0, 'nothing yet: the webserver has not arrived')

  const late = {
    get: (serviceName) =>
      serviceName === 'webServer'
        ? { register(route) { routes.push(route); return () => {} } }
        : undefined,
    effect: (factory) => factory(),
  }
  pending(late)

  assert.deepEqual(
    routes.map((route) => route.path),
    ['/side-chat/handoff', '/side-chat/context', '/side-chat/mode', '/side-chat/sync'],
  )
})

test('rejects a non-GET request without touching persistence', async () => {
  const { ctx, routes } = withWebServer()
  const reply = await call({ ctx, routes }, { method: 'POST', url: '/side-chat/handoff?child=abc' })
  assert.equal(reply.status, 405)
  assert.equal(reply.json.ok, false)
})

test('rejects a missing or malformed child id', async () => {
  const { ctx, routes } = withWebServer()
  const missing = await call({ ctx, routes }, { url: '/side-chat/handoff' })
  assert.equal(missing.status, 400)

  const hostile = await call({ ctx, routes }, { url: '/side-chat/handoff?child=../../etc/passwd' })
  assert.equal(hostile.status, 400)
})

test('reports an unmounted persistence service instead of pretending to be empty', async () => {
  const { ctx, routes } = withWebServer()
  const reply = await call({ ctx, routes }, { url: '/side-chat/handoff?child=session-child-1&parent=session-main' })
  assert.equal(reply.status, 503)
  assert.match(reply.json.error, /persistence/)
})

test('answers with the last prose of an existing side chat', async () => {
  const events = logWith('  use a Map, not an array  ', 2)
  const closed = []
  const { ctx, routes } = withWebServer()
  ctx.get = (serviceName) =>
    serviceName === 'webServer'
      ? { register: (route) => (routes.push(route), () => {}) }
      : {
          async open(id, mode) {
            assert.equal(id, 'session-child-1')
            assert.equal(mode, 'read')
            return {
              header: { title: 'Side chat · main · fork 3', parentSession: 'session-main' },
              async read() {
                return { events }
              },
              async close() {
                closed.push(id)
              },
            }
          },
        }

  const reply = await call({ ctx, routes }, { url: '/side-chat/handoff?child=session-child-1&parent=session-main' })

  assert.equal(reply.status, 200)
  assert.deepEqual(reply.json, {
    ok: true,
    childSessionId: 'session-child-1',
    title: 'Side chat · main · fork 3',
    text: 'use a Map, not an array',
    turn: 2,
    truncated: false,
  })
  assert.equal(reply.headers['cache-control'], 'no-store')
  assert.deepEqual(closed, ['session-child-1'], 'the read handle must be closed')
})

test('truncates a very long answer and says so', async () => {
  const events = logWith('x'.repeat(9000), 1)
  const { ctx, routes } = withWebServer()
  ctx.get = (serviceName) =>
    serviceName === 'webServer'
      ? { register: (route) => (routes.push(route), () => {}) }
      : {
          async open() {
            return { header: { parentSession: 'session-main' }, read: async () => ({ events }), close: async () => {} }
          },
        }

  const reply = await call({ ctx, routes }, { url: '/side-chat/handoff?child=session-child-1&parent=session-main' })
  assert.equal(reply.status, 200)
  assert.equal(reply.json.text.length, 8000)
  assert.equal(reply.json.truncated, true)
  assert.equal(reply.json.turn, 1)
})

test('maps an unreadable side chat to 404', async () => {
  const { ctx, routes } = withWebServer()
  ctx.get = (serviceName) =>
    serviceName === 'webServer'
      ? { register: (route) => (routes.push(route), () => {}) }
      : {
          async open() {
            throw new Error('no such session')
          },
        }

  const reply = await call({ ctx, routes }, { url: '/side-chat/handoff?child=session-gone&parent=session-main' })
  assert.equal(reply.status, 404)
  assert.match(reply.json.error, /no such session/)
})

test('mainProgress extracts one prose entry per new assistant turn', () => {
  assert.deepEqual(mainProgress([
    ...logWith('older outline', 0),
    {
      seq: 3,
      type: 'assistant/message',
      data: { turn: 2, step: 0, message: { content: [{ type: 'tool-call', name: 'bash' }] } },
    },
    {
      seq: 4,
      type: 'assistant/message',
      data: { turn: 2, step: 1, message: { content: [{ type: 'text', text: 'implemented the sync route' }] } },
    },
    {
      seq: 5,
      type: 'assistant/message',
      data: { turn: 2, step: 2, message: { content: [{ type: 'text', text: 'duplicate progress line' }] } },
    },
  ]), [
    { turn: 0, seq: 1, text: 'older outline' },
    { turn: 2, seq: 4, text: 'implemented the sync route' },
  ])
})
test('lastAnswer prefers the newest prose and skips tool-only messages', () => {
  const events = [
    ...logWith('older answer', 0),
    {
      seq: 3,
      type: 'assistant/message',
      data: { turn: 1, step: 0, message: { content: [{ type: 'tool-call', name: 'bash' }] } },
    },
    {
      seq: 4,
      type: 'assistant/message',
      data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '' }] } },
    },
    {
      seq: 5,
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 2,
        message: {
          content: [
            { type: 'text', text: 'first para' },
            { type: 'text', text: 'second para' },
          ],
        },
      },
    },
  ]
  assert.deepEqual(lastAnswer(events), { text: 'first para\nsecond para', turn: 1 })
})

test('lastAnswer reads both the stored and the in-memory part shapes', () => {
  // The log tags parts `type` and keeps them under `data.message.content`;
  // older in-memory shapes used `kind`, and a user message keeps parts under
  // `data.content`. Reading only one of these made every carry-back answer
  // "no answer yet" even though the tests were green.
  const stored = logWith('stored prose', 2)
  assert.deepEqual(lastAnswer(stored), { text: 'stored prose', turn: 2 })

  const legacy = [
    { seq: 0, type: 'assistant/message', data: { turn: 3, message: { content: [{ kind: 'text', text: 'legacy prose' }] } } },
  ]
  assert.deepEqual(lastAnswer(legacy), { text: 'legacy prose', turn: 3 })

  const flat = [{ seq: 0, type: 'assistant/message', data: { turn: 4, content: [{ type: 'text', text: 'flat prose' }] } }]
  assert.deepEqual(lastAnswer(flat), { text: 'flat prose', turn: 4 })
})

test('lastAnswer tolerates junk and finds nothing in an empty log', () => {
  assert.equal(lastAnswer([]), undefined)
  assert.equal(lastAnswer([null, {}, { type: 'assistant/message', data: null }, { type: 'assistant/message', data: { message: { content: 'nope' } } }]), undefined)
})

/**
 * Build a host context with agents and a real scoped tool-guard surface.
 *
 * @param {object} options - whether the agent is live.
 * @returns {object} harness with route caller and calls.
 */
function withModeAgent({ sessionId = 'session-child-1', live = true } = {}) {
  const harness = withWebServer()
  const calls = { guard: 0, dispose: 0, allowed: 0 }
  const listeners = new Map()
  let guard
  const tools = {
    guard(check) {
      calls.guard += 1
      guard = check
      return () => {
        calls.dispose += 1
        guard = undefined
      }
    },
  }
  const ctx = {
    get(name) {
      return name === 'tools' ? tools : undefined
    },
    effect(factory) {
      return factory()
    },
  }
  let agent = live ? { id: sessionId, ctx, inject() {} } : undefined
  const registry = { get: (id) => (id === sessionId ? agent : undefined) }
  const inner = harness.ctx.get
  harness.ctx.get = (name) => (name === 'agents' ? registry : inner(name))
  harness.ctx.on = (event, listener) => {
    listeners.set(event, [...(listeners.get(event) ?? []), listener])
    return () => {
      listeners.set(event, (listeners.get(event) ?? []).filter((candidate) => candidate !== listener))
    }
  }
  return {
    ...harness,
    calls,
    get agent() {
      return agent
    },
    setLive(next) {
      agent = next ? { id: sessionId, ctx, inject() {} } : undefined
    },
    emit(event, payload) {
      for (const listener of listeners.get(event) ?? []) listener(payload)
    },
    check(name) {
      calls.allowed += 1
      return guard === undefined ? undefined : guard({ name })
    },
  }
}


/**
 * Build a host context that also has an agent registry.
 * @param {(sessionId: string) => object | undefined} lookup - what `agents.get` answers.
 * @returns {{ ctx: object, routes: object[], injected: object[] }} harness.
 */
function withAgents(lookup) {
  const harness = withWebServer()
  const injected = []
  const registry = {
    get(sessionId) {
      const agent = lookup(sessionId)
      if (agent === undefined) return undefined
      return {
        inject(message) {
          injected.push(message)
          if (typeof agent.onInject === 'function') agent.onInject(message)
        },
      }
    },
  }
  const inner = harness.ctx.get
  harness.ctx.get = (serviceName) => (serviceName === 'agents' ? registry : inner(serviceName))
  return { ...harness, injected }
}

test('the mode route defaults to consultation and can be switched on demand', async () => {
  const harness = withModeAgent()
  const reply = await call(harness, {
    method: 'POST',
    url: '/side-chat/mode',
    path: '/side-chat/mode',
    headers: { 'x-side-chat': '1' },
    body: JSON.stringify({ sessionId: 'session-child-1', mode: 'write' }),
  })
  assert.equal(reply.status, 200)
  assert.deepEqual(reply.json, { ok: true, sessionId: 'session-child-1', mode: 'write' })
  assert.equal(harness.calls.guard, 1)
  assert.equal(harness.check('write-file'), undefined)
  const back = await call(harness, {
    method: 'POST',
    url: '/side-chat/mode',
    path: '/side-chat/mode',
    headers: { 'x-side-chat': '1' },
    body: JSON.stringify({ sessionId: 'session-child-1', mode: 'consult' }),
  })
  assert.equal(back.status, 200)
  assert.match(harness.check('write-file'), /consultation mode/)
  assert.equal(harness.check('web-search'), undefined)
})

test('consultation is enforced before the user ever switches to write mode', async () => {
  const harness = withModeAgent()
  const reply = await call(harness, {
    method: 'POST',
    url: '/side-chat/mode',
    path: '/side-chat/mode',
    headers: { 'x-side-chat': '1' },
    body: JSON.stringify({ sessionId: 'session-child-1', mode: 'consult' }),
  })

  assert.equal(reply.status, 200)
  assert.equal(harness.calls.guard, 1)
  for (const name of ['bash', 'pwsh', 'write', 'edit', 'str_replace_editor', 'terminal_send', 'mcp__fs__write', 'todo_write', 'working_directory', 'unknown_future_tool', 'mcp__anything__read']) {
    assert.match(harness.check(name), /consultation mode/, `${name} must be denied`)
  }
  for (const name of ['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'job_output', 'job_list', 'schedule_list', 'terminal_read', 'session_event_read']) {
    assert.equal(harness.check(name), undefined, `${name} must remain available`)
  }
})

test('a consultation request made before the Agent exists is applied on creation', async () => {
  const harness = withModeAgent({ live: false })
  const reply = await call(harness, {
    method: 'POST',
    url: '/side-chat/mode',
    path: '/side-chat/mode',
    headers: { 'x-side-chat': '1' },
    body: JSON.stringify({ sessionId: 'session-child-1', mode: 'consult' }),
  })
  assert.equal(reply.status, 200)
  assert.equal(harness.calls.guard, 0, 'nothing to guard until the Agent is live')

  harness.setLive(true)
  harness.emit('agent/created', { agent: harness.agent })

  assert.equal(harness.calls.guard, 1)
  assert.match(harness.check('write'), /consultation mode/)
})

test('the mode route reports the current mode over GET', async () => {
  const harness = withModeAgent()
  const initial = await call(harness, {
    url: '/side-chat/mode?sessionId=session-child-1',
    path: '/side-chat/mode',
  })
  assert.equal(initial.status, 200)
  assert.equal(initial.json.mode, 'consult')

  await call(harness, {
    method: 'POST',
    url: '/side-chat/mode',
    path: '/side-chat/mode',
    headers: { 'x-side-chat': '1' },
    body: JSON.stringify({ sessionId: 'session-child-1', mode: 'write' }),
  })
  const current = await call(harness, {
    url: '/side-chat/mode?sessionId=session-child-1',
    path: '/side-chat/mode',
  })
  assert.equal(current.status, 200)
  assert.equal(current.json.mode, 'write')
})

test('the mode route rejects malformed requests and cold sessions', async () => {
  const harness = withModeAgent()
  const send = (body) => call(harness, {
    method: 'POST',
    url: '/side-chat/mode',
    path: '/side-chat/mode',
    headers: { 'x-side-chat': '1' },
    body,
  })
  assert.equal((await send(JSON.stringify({ sessionId: 'bad id', mode: 'write' }))).status, 400)
  assert.equal((await send(JSON.stringify({ sessionId: 'session-child-1', mode: 'nope' }))).status, 400)
  const cold = await call(withModeAgent({ live: false }), {
    method: 'POST',
    url: '/side-chat/mode',
    path: '/side-chat/mode',
    headers: { 'x-side-chat': '1' },
    body: JSON.stringify({ sessionId: 'session-child-1', mode: 'write' }),
  })
  assert.equal(cold.status, 409)
})


test('the context route rejects a non-POST request', async () => {
  const harness = withAgents(() => ({}))
  const reply = await call(harness, { method: 'GET', url: '/side-chat/context', path: '/side-chat/context' })
  assert.equal(reply.status, 405)
  assert.equal(reply.json.ok, false)
})

test('the context route rejects a malformed body, session, or text', async () => {
  const harness = withAgents(() => ({}))
  const send = (body) => call(harness, {
    method: 'POST',
    url: '/side-chat/context',
    path: '/side-chat/context',
    headers: { 'x-side-chat': '1' },
    body,
  })

  assert.equal((await send('not json')).status, 400)
  assert.equal((await send(JSON.stringify({ sessionId: '../etc/passwd', text: 'hi' }))).status, 400)
  assert.equal((await send(JSON.stringify({ sessionId: 'session-main' }))).status, 400)
  assert.equal((await send(JSON.stringify({ sessionId: 'session-main', text: '   ' }))).status, 400)
  assert.equal(harness.injected.length, 0)
})

test('the context route refuses an oversized body before parsing it', async () => {
  const harness = withAgents(() => ({}))
  const huge = JSON.stringify({ sessionId: 'session-main', text: 'x'.repeat(60000) })
  const reply = await call(harness, {
    method: 'POST',
    url: '/side-chat/context',
    path: '/side-chat/context',
    headers: { 'x-side-chat': '1' },
    body: huge,
  })
  assert.equal(reply.status, 400)
  assert.match(reply.json.error, /too large/)
})

test('the context route degrades when the agent registry or the agent is missing', async () => {
  const registryGone = withWebServer()
  const noRegistry = await call(registryGone, {
    method: 'POST',
    url: '/side-chat/context',
    headers: { 'x-side-chat': '1' },
    path: '/side-chat/context',
    body: JSON.stringify({ sessionId: 'session-main', text: 'note' }),
  })
  assert.equal(noRegistry.status, 503)
  assert.match(noRegistry.json.error, /agent registry/)

  const cold = withAgents(() => undefined)
  const notLive = await call(cold, {
    method: 'POST',
    url: '/side-chat/context',
    headers: { 'x-side-chat': '1' },
    path: '/side-chat/context',
    body: JSON.stringify({ sessionId: 'session-main', text: 'note' }),
  })
  assert.equal(notLive.status, 409)
  assert.match(notLive.json.error, /not live/)
})

test('the context route queues the note as plugin-sourced user context', async () => {
  const harness = withAgents((sessionId) => (sessionId === 'session-main' ? {} : undefined))
  const reply = await call(harness, {
    method: 'POST',
    url: '/side-chat/context',
    headers: { 'x-side-chat': '1' },
    path: '/side-chat/context',
    body: JSON.stringify({ sessionId: 'session-main', text: 'use a Map, not an array' }),
  })

  assert.equal(reply.status, 200)
  assert.deepEqual(reply.json, { ok: true, sessionId: 'session-main' })
  assert.equal(harness.injected.length, 1)
  const [message] = harness.injected
  assert.equal(message.role, 'user')
  assert.deepEqual(message.source, { kind: 'side-chat' })
  assert.deepEqual(message.content, [{ type: 'text', text: 'use a Map, not an array' }])
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length > 0)
})

test('the context route reports a failing inject as a server error', async () => {
  const harness = withAgents(() => ({
    onInject() {
      throw new Error('agent is disposing')
    },
  }))
  const reply = await call(harness, {
    method: 'POST',
    url: '/side-chat/context',
    headers: { 'x-side-chat': '1' },
    path: '/side-chat/context',
    body: JSON.stringify({ sessionId: 'session-main', text: 'note' }),
  })
  assert.equal(reply.status, 500)
  assert.match(reply.json.error, /disposing/)
})

test('the sync route reads only main-line prose after the inherited cut', async () => {
  const childEvents = logWith('side chat answer', 1)
  const parentEvents = [
    ...logWith('already inherited', 0),
    {
      seq: 3,
      type: 'assistant/message',
      data: { turn: 2, step: 0, message: { content: [{ type: 'text', text: 'main-line progress after fork' }] } },
    },
  ]
  const closed = []
  const { ctx, routes } = withWebServer()
  ctx.get = (serviceName) =>
    serviceName === 'webServer'
      ? { register: (route) => (routes.push(route), () => {}) }
      : {
          async open(id) {
            return id === 'session-child-1'
              ? {
                  header: { parentSession: 'session-main', isSeeded: true },
                  inheritedEventCount: 3,
                  read: async () => ({ events: childEvents }),
                  close: async () => { closed.push(id) },
                }
              : {
                  read: async (offset) => {
                    assert.equal(offset, 3)
                    return { events: parentEvents.slice(offset) }
                  },
                  close: async () => { closed.push(id) },
                }
          },
        }

  const reply = await call({ ctx, routes }, {
    url: '/side-chat/sync?child=session-child-1&parent=session-main',
    path: '/side-chat/sync',
  })
  assert.equal(reply.status, 200)
  assert.equal(reply.json.forkPoint, 3)
  assert.equal(reply.json.turns, 1)
  assert.deepEqual(reply.json.entries, [{ turn: 2, seq: 3, text: 'main-line progress after fork' }])
  assert.equal(reply.json.cursor, 3)
  assert.equal(reply.json.hasMore, false)
  assert.equal(reply.json.text, 'main-line progress after fork')
  assert.deepEqual(closed, ['session-child-1', 'session-main'])
})

test('the sync route resumes after the confirmed cursor instead of replaying earlier entries', async () => {
  const parentEvents = [
    ...logWith('already inherited', 0),
    { seq: 3, type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'already synced' }] } } },
    { seq: 4, type: 'assistant/message', data: { turn: 2, message: { content: [{ type: 'text', text: 'new progress' }] } } },
  ]
  const { ctx, routes } = withWebServer()
  ctx.get = (serviceName) =>
    serviceName === 'webServer'
      ? { register: (route) => (routes.push(route), () => {}) }
      : {
          async open(id) {
            return id === 'session-child-1'
              ? {
                  header: { parentSession: 'session-main', isSeeded: true },
                  inheritedEventCount: 3,
                  read: async () => ({ events: parentEvents.slice(0, 3) }),
                  close: async () => {},
                }
              : {
                  read: async (offset) => {
                    assert.equal(offset, 4)
                    return { events: parentEvents.slice(offset) }
                  },
                  close: async () => {},
                }
          },
        }

  const reply = await call({ ctx, routes }, {
    url: '/side-chat/sync?child=session-child-1&parent=session-main&after=3',
    path: '/side-chat/sync',
  })
  assert.equal(reply.status, 200)
  assert.deepEqual(reply.json.entries, [{ turn: 2, seq: 4, text: 'new progress' }])
  assert.equal(reply.json.cursor, 4)
  assert.equal(reply.json.text, 'new progress')
})

test('the sync route refuses a malformed cursor', async () => {
  const { ctx, routes } = withWebServer()
  ctx.get = (serviceName) => serviceName === 'webServer'
    ? { register: (route) => (routes.push(route), () => {}) }
    : {
        async open() {
          return {
            header: { parentSession: 'session-main' },
            inheritedEventCount: 3,
            read: async () => ({ events: [] }),
            close: async () => {},
          }
        },
      }
  const reply = await call({ ctx, routes }, {
    url: '/side-chat/sync?child=session-child-1&parent=session-main&after=nope',
    path: '/side-chat/sync',
  })
  assert.equal(reply.status, 400)
  assert.match(reply.json.error, /cursor/)
})

test('the sync route refuses a side chat from another parent', async () => {
  const { ctx, routes } = withWebServer()
  ctx.get = (serviceName) =>
    serviceName === 'webServer'
      ? { register: (route) => (routes.push(route), () => {}) }
      : {
          async open(id) {
            return {
              header: { parentSession: 'session-other', isSeeded: true },
              inheritedEventCount: 3,
              read: async () => ({ events: [] }),
              close: async () => {},
            }
          },
        }
  const reply = await call({ ctx, routes }, {
    url: '/side-chat/sync?child=session-child-1&parent=session-main',
    path: '/side-chat/sync',
  })
  assert.equal(reply.status, 403)
})
test('the handoff route requires the parent it belongs to', async () => {
  const { ctx, routes } = withWebServer()
  const missing = await call({ ctx, routes }, { url: '/side-chat/handoff?child=session-child-1' })
  assert.equal(missing.status, 400)
  assert.match(missing.json.error, /parent/)

  const malformed = await call({ ctx, routes }, { url: '/side-chat/handoff?child=session-child-1&parent=../nope' })
  assert.equal(malformed.status, 400)
  assert.match(malformed.json.error, /parent/)
})

test('the handoff route refuses a side chat forked from another session', async () => {
  const { ctx, routes } = withWebServer()
  ctx.get = (serviceName) =>
    serviceName === 'webServer'
      ? { register: (route) => (routes.push(route), () => {}) }
      : {
          async open() {
            return {
              header: { title: 'Side chat · someone else', parentSession: 'session-other' },
              read: async () => ({ events: [] }),
              close: async () => {},
            }
          },
        }

  const reply = await call({ ctx, routes }, { url: '/side-chat/handoff?child=session-child-1&parent=session-main' })
  assert.equal(reply.status, 403)
  assert.match(reply.json.error, /does not belong/)
})

test('refuses a request that another origin drove', async () => {
  const { ctx, routes } = withWebServer()
  const url = '/side-chat/handoff?child=session-child-1&parent=session-main'

  const otherOrigin = await call({ ctx, routes }, { url, headers: { origin: 'http://evil.example' } })
  assert.equal(otherOrigin.status, 403)
  assert.match(otherOrigin.json.error, /untrusted/)

  const crossSite = await call({ ctx, routes }, { url, headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(crossSite.status, 403)

  const stranger = await call({ ctx, routes }, { url, headers: { origin: 'http://localhost:9999' } })
  assert.equal(stranger.status, 403)
})

test('a same-origin handoff request passes the origin fence', async () => {
  const { ctx, routes } = withWebServer()
  ctx.get = (serviceName) =>
    serviceName === 'webServer'
      ? { register: (route) => (routes.push(route), () => {}) }
      : {
          async open() {
            return {
              header: { parentSession: 'session-main' },
              read: async () => ({ events: logWith('ok', 0) }),
              close: async () => {},
            }
          },
        }

  const reply = await call(
    { ctx, routes },
    {
      url: '/side-chat/handoff?child=session-child-1&parent=session-main',
      headers: { origin: 'http://127.0.0.1:3080', 'sec-fetch-site': 'same-origin' },
    },
  )
  assert.equal(reply.status, 200)
})

test('the context route refuses a write without its marker or from another origin', async () => {
  const harness = withAgents(() => ({}))
  const body = JSON.stringify({ sessionId: 'session-main', text: 'note' })
  const send = (headers) => call(harness, {
    method: 'POST',
    url: '/side-chat/context',
    path: '/side-chat/context',
    headers,
    body,
  })

  const unmarked = await send({})
  assert.equal(unmarked.status, 403)
  assert.match(unmarked.json.error, /marker/)

  const markedButCrossOrigin = await send({ 'x-side-chat': '1', origin: 'http://evil.example' })
  assert.equal(markedButCrossOrigin.status, 403)
  assert.match(markedButCrossOrigin.json.error, /untrusted/)
  assert.equal(harness.injected.length, 0, 'nothing may be injected by a refused request')
})

test('the plugin announces a name', () => {
  assert.equal(typeof name, 'string')
  assert.equal(name, 'dsh-side-chat')
})
