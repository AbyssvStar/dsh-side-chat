/**
 * Host half of dsh-side-chat.
 *
 * Three jobs:
 *
 * 1. Be a Loader row, because a browser half is only discovered through one
 *    (see `dsh.client` in package.json).
 * 2. Serve the one thing the browser cannot compute for itself: the text of a
 *    side chat's last answer, so "carry back to the main line" can put it in
 *    the parent's composer without the user copying by hand.
 * 3. Queue that answer as model-facing context on the parent session, for users
 *    who want the conclusion available to the next turn without putting words
 *    in their own mouth.
 *
 * Why a route instead of a session event: an out-of-tree plugin cannot write a
 * durable, model-visible event into a session log. `session.append` accepts any
 * type in memory, but the persistence read path rejects a log whose types are
 * outside `KNOWN_SESSION_EVENT_TYPES` ("unknown to this harness and not marked
 * ignorable"), and only in-tree code may append ignorable plugin records — which
 * never reach the model anyway. Reading the child's log, and handing text to
 * `agent.inject` (which persists a plain `user/message`), are the supported
 * paths.
 */

/** Plugin name shown by the Loader. */
export const name = 'dsh-side-chat'

/** HTTP path the browser half calls to read a side chat's newest answer. */
const HANDOFF_PATH = '/side-chat/handoff'

/** HTTP path the browser half calls to drop a note into the main line's context. */
const CONTEXT_PATH = '/side-chat/context'

/** HTTP path the browser half calls to switch one side chat's tool access. */
const MODE_PATH = '/side-chat/mode'

/** HTTP path returning main-line progress after one side chat's fork point. */
const SYNC_PATH = '/side-chat/sync'

/** Upper bound on the text handed to the browser; the composer is not a buffer. */
const MAX_TEXT = 8000

/** Upper bound on a request body; anything larger is not a note from a side chat. */
const MAX_BODY = 24000

/** How far back to look for an answer before giving up. */
const MAX_EVENTS_SCANNED = 200

/** Most progress entries one sync response may carry. */
const MAX_PROGRESS_ENTRIES = 12

/**
 * Host services this plugin can use. The webserver is requested optionally
 * below, so a profile without one (headless, tui) keeps working and the browser
 * half degrades to "copy it yourself".
 */
export const inject = []

/**
 * Register the routes once a webserver is live.
 *
 * The dependency is declared through `ctx.inject` instead of a plain
 * `ctx.get('webServer')` at apply time. Plugin bodies run as soon as their own
 * dependencies are ready, which is not necessarily after the webserver's own
 * fiber became active: reading the service eagerly returned `undefined`, the
 * routes were never registered, and every carry-back in the browser hit an
 * empty 404. `ctx.inject` keeps this half inert on profiles without a
 * webserver (headless, tui) instead of failing them.
 *
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  const modes = new Map()
  const guarded = new Set()

  ctx.effect(() => () => {
    guarded.clear()
    modes.clear()
  }, 'dsh-side-chat: side-chat tool modes')

  ctx.on?.('agent/created', ({ agent }) => {
    if (agent === undefined || typeof agent.id !== 'string') return
    if (!modes.has(agent.id)) return
    installConsultGuard(agent, agent.id, modes, guarded)
  })
  ctx.on?.('agent/disposed', ({ agent }) => {
    if (agent !== undefined && typeof agent.id === 'string') guarded.delete(agent.id)
  })

  ctx.inject(['webServer'], (server) => {
    const webServer = server.get('webServer')
    if (webServer === undefined || typeof webServer.register !== 'function') return
    server.effect(
      () => webServer.register({ kind: 'exact', path: HANDOFF_PATH, handler: (req, res) => { void handle(server, req, res) } }),
      'dsh-side-chat: handoff route',
    )
    server.effect(
      () => webServer.register({ kind: 'exact', path: CONTEXT_PATH, handler: (req, res) => { void handleContext(server, req, res) } }),
      'dsh-side-chat: context route',
    )
    server.effect(
      () => webServer.register({ kind: 'exact', path: MODE_PATH, handler: (req, res) => { void handleMode(server, req, res, modes, guarded) } }),
      'dsh-side-chat: mode route',
    )
    server.effect(
      () => webServer.register({ kind: 'exact', path: SYNC_PATH, handler: (req, res) => { void handleSync(server, req, res) } }),
      'dsh-side-chat: sync route',
    )
  })
}

/**
 * Serve one side chat's last answer.
 * @param ctx - Host plugin context.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handle(ctx, req, res) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    send(res, 405, { ok: false, error: 'method not allowed' })
    return
  }
  if (!trusted(req)) {
    send(res, 403, { ok: false, error: 'untrusted request origin' })
    return
  }
  const params = queryOf(req)
  const child = params === undefined ? '' : params.get('child') || ''
  const parent = params === undefined ? '' : params.get('parent') || ''
  if (!isSessionId(child)) {
    send(res, 400, { ok: false, error: 'invalid child session id' })
    return
  }
  if (!isSessionId(parent)) {
    send(res, 400, { ok: false, error: 'invalid parent session id' })
    return
  }
  const persistence = ctx.get('sessionPersistence')
  if (persistence === undefined || typeof persistence.open !== 'function') {
    send(res, 503, { ok: false, error: 'session persistence is not mounted' })
    return
  }

  let handle
  try {
    handle = await persistence.open(child, 'read')
  } catch (error) {
    send(res, 404, { ok: false, error: describe(error) })
    return
  }
  try {
    // Ownership, not authentication: knowing a session id is not a licence to
    // read its prose. A side chat is a fork, so its header names the parent.
    const owner = handle.header === null || typeof handle.header !== 'object' ? undefined : handle.header.parentSession
    if (owner !== parent) {
      send(res, 403, { ok: false, error: 'this side chat does not belong to that session' })
      return
    }
    const { events } = await handle.read()
    const answer = lastAnswer(events)
    send(res, 200, {
      ok: true,
      childSessionId: child,
      title: titleOf(handle.header),
      text: answer === undefined ? '' : answer.text.slice(0, MAX_TEXT),
      turn: answer === undefined ? null : answer.turn,
      truncated: answer !== undefined && answer.text.length > MAX_TEXT,
    })
  } catch (error) {
    send(res, 500, { ok: false, error: describe(error) })
  } finally {
    try {
      await handle.close()
    } catch {
      // A read handle that fails to close holds nothing worth reporting.
    }
  }
}

/**
 * Queue a side chat's conclusion as model-facing context on the main line.
 *
 * `agent.inject` is the one supported way to make text visible to the next turn
 * without saying it in the user's voice and without waking an idle session: the
 * message persists as an ordinary `user/message` whose `source.kind` marks it as
 * plugin context, and the stock chat view already renders those as a context
 * line rather than a bubble.
 *
 * @param ctx - Host plugin context.
 * @param req - Node request.
 * @param res - Node response.
 */
/**
 * Switch one side chat between read-only consultation and normal tool access.
 *
 * The browser cannot enforce tool permissions; this host route owns that
 * decision. Consultation is the default for every side chat. Switching to write
 * mode registers an agent-scoped guard on the live agent, so the policy follows
 * that session rather than the UI tab.
 *
 * @param ctx - Host plugin context.
 * @param req - Node request.
 * @param res - Node response.
 * @param modes - child session id → mode.
 * @param guarded - child session ids whose live agent has a guard.
 */
async function handleMode(ctx, req, res, modes, guarded) {
  const method = (req.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'POST') {
    send(res, 405, { ok: false, error: 'method not allowed' })
    return
  }
  if (!trusted(req)) {
    send(res, 403, { ok: false, error: 'untrusted request origin' })
    return
  }
  if (method === 'GET') {
    const params = queryOf(req)
    const sessionId = params === undefined ? '' : params.get('sessionId') || ''
    if (!isSessionId(sessionId)) {
      send(res, 400, { ok: false, error: 'invalid session id' })
      return
    }
    const mode = modes.get(sessionId) ?? 'consult'
    // A restored side chat may not have been registered by this page yet. GET
    // records the effective policy and installs the guard if its Agent is live.
    modes.set(sessionId, mode)
    const agents = ctx.get('agents')
    const agent = agents !== undefined && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
    if (agent !== undefined) installConsultGuard(agent, sessionId, modes, guarded)
    send(res, 200, { ok: true, sessionId, mode })
    return
  }
  if (headerOf(req, 'x-side-chat') !== '1') {
    send(res, 403, { ok: false, error: 'missing request marker' })
    return
  }
  let body
  try {
    body = await readBody(req)
  } catch (error) {
    send(res, 400, { ok: false, error: describe(error) })
    return
  }
  const sessionId = body !== null && typeof body === 'object' ? body.sessionId : undefined
  const mode = body !== null && typeof body === 'object' ? body.mode : undefined
  if (!isSessionId(sessionId)) {
    send(res, 400, { ok: false, error: 'invalid session id' })
    return
  }
  if (mode !== 'consult' && mode !== 'write') {
    send(res, 400, { ok: false, error: 'mode must be consult or write' })
    return
  }

  const agents = ctx.get('agents')
  const agent = agents !== undefined && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
  if (mode === 'consult') {
    // A not-yet-live Agent is picked up by the `agent/created` listener before
    // queued input is released.
    modes.set(sessionId, 'consult')
    if (agent !== undefined) installConsultGuard(agent, sessionId, modes, guarded)
    send(res, 200, { ok: true, sessionId, mode })
    return
  }
  if (agent === undefined || typeof agent.ctx?.effect !== 'function') {
    send(res, 409, { ok: false, error: 'the side chat is not live; open it before allowing writes' })
    return
  }
  if (!installConsultGuard(agent, sessionId, modes, guarded)) {
    send(res, 503, { ok: false, error: 'the tool registry is not mounted' })
    return
  }
  // Only commit write access after the guard is known to be present. A failed
  // switch must not leave a latent write grant for a later Agent.
  modes.set(sessionId, 'write')
  send(res, 200, { ok: true, sessionId, mode })
}

/**
 * Install or reuse the consultation guard on one live Agent.
 *
 * Guards are monotonic and scoped to the Agent. The guard reads the desired
 * mode at execution time, so toggling access never removes or stacks one.
 *
 * @param agent - live Agent owning the scoped tool registry.
 * @param sessionId - its session id.
 * @param modes - session id → desired mode.
 * @param guarded - session ids whose current Agent already owns the guard.
 * @returns true when the guard exists, false when the registry is unavailable.
 */
function installConsultGuard(agent, sessionId, modes, guarded) {
  if (guarded.has(sessionId)) return true
  try {
    const tools = agent.ctx.get('tools')
    if (tools === undefined || typeof tools.guard !== 'function') return false
    const dispose = tools.guard((execution) => {
      if ((modes.get(sessionId) ?? 'consult') !== 'consult') return undefined
      const name = typeof execution?.name === 'string' ? execution.name.toLowerCase() : ''
      return mayMutate(name)
        ? 'This side chat is in consultation mode. Allow writes before running side-effecting tools.'
        : undefined
    })
    agent.ctx.effect(() => dispose, 'dsh-side-chat: consultation guard')
    guarded.add(sessionId)
    return true
  } catch {
    return false
  }
}

/**
 * Whether consultation mode must deny a tool.
 *
 * Consultation is an allowlist, not a blacklist: new DSH tools, MCP tools,
 * and third-party tools default to denied until the user explicitly allows
 * writes for this side chat. Only known read-only/introspection tools pass.
 *
 * @param name - lower-case model-facing tool name.
 * @returns true when consultation mode must deny it.
 */
function mayMutate(name) {
  if (name === '') return true
  if (name.startsWith('mcp__')) return true
  const normalized = name.replaceAll('-', '_')
  return !READ_ONLY_TOOL_NAMES.has(normalized)
}

/** Known read-only/lookup tools. Anything absent is denied in consultation mode. */
const READ_ONLY_TOOL_NAMES = new Set([
  'read', 'read_image', 'glob', 'grep',
  'web_search', 'web_fetch', 'list_subagent_models',
  'get_goal', 'job_output', 'job_list',
  'schedule_list', 'session_search', 'session_event_search',
  'session_trace', 'session_event_trace', 'session_event_read',
  'terminal_read', 'terminal_list', 'cordis_inspect_list',
  'cordis_inspect_query', 'load_workspace_dependencies',
])

/**
 * Read main-line prose added after the side chat's exact fork point.
 *
 * The side chat log is the ownership proof and carries the inherited prefix
 * length; the main-line log is only read after that cut. Both handles are
 * closed before returning. No model call and no write happen here.
 *
 * @param ctx - Host plugin context.
 * @param req - Node request.
 * @param res - Node response.
 */
async function handleSync(ctx, req, res) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    send(res, 405, { ok: false, error: 'method not allowed' })
    return
  }
  if (!trusted(req)) {
    send(res, 403, { ok: false, error: 'untrusted request origin' })
    return
  }
  const params = queryOf(req)
  const child = params === undefined ? '' : params.get('child') || ''
  const parent = params === undefined ? '' : params.get('parent') || ''
  if (!isSessionId(child)) {
    send(res, 400, { ok: false, error: 'invalid child session id' })
    return
  }
  if (!isSessionId(parent)) {
    send(res, 400, { ok: false, error: 'invalid parent session id' })
    return
  }
  const persistence = ctx.get('sessionPersistence')
  if (persistence === undefined || typeof persistence.open !== 'function') {
    send(res, 503, { ok: false, error: 'session persistence is not mounted' })
    return
  }
  let childHandle
  let parentHandle
  try {
    try {
      childHandle = await persistence.open(child, 'read')
    } catch (error) {
      send(res, 404, { ok: false, error: describe(error) })
      return
    }
    const owner = childHandle.header === null || typeof childHandle.header !== 'object' ? undefined : childHandle.header.parentSession
    if (owner !== parent) {
      send(res, 403, { ok: false, error: 'this side chat does not belong to that session' })
      return
    }
    const inherited = childHandle.inheritedEventCount
    if (!Number.isSafeInteger(inherited) || inherited < 0) {
      send(res, 409, { ok: false, error: 'the side chat has no known fork point' })
      return
    }
    try {
      parentHandle = await persistence.open(parent, 'read')
    } catch (error) {
      send(res, 404, { ok: false, error: describe(error) })
      return
    }
    const afterParam = params.get('after')
    if (afterParam !== null && !/^\d+$/.test(afterParam)) {
      send(res, 400, { ok: false, error: 'invalid sync cursor' })
      return
    }
    // inheritedEventCount is the number of copied events, so the last copied
    // sequence is one lower. A saved cursor is that last consumed sequence.
    const floor = inherited > 0 ? inherited - 1 : -1
    const requested = afterParam === null ? floor : Number(afterParam)
    if (!Number.isSafeInteger(requested) || requested < -1) {
      send(res, 400, { ok: false, error: 'invalid sync cursor' })
      return
    }
    const after = Math.max(floor, requested)
    const readOffset = Math.max(inherited, after + 1)
    const { events } = await parentHandle.read(readOffset)
    const available = mainProgress(events, readOffset).filter((entry) => entry.seq > after)
    const progress = []
    let textLength = 0
    for (const entry of available) {
      const separator = progress.length === 0 ? 0 : 2
      if (progress.length > 0 && textLength + separator + entry.text.length > MAX_TEXT) break
      progress.push(entry)
      textLength += separator + entry.text.length
      if (progress.length >= MAX_PROGRESS_ENTRIES) break
    }
    const text = progress.map((entry) => entry.text).join('\n\n')
    const cursor = progress.length === 0 ? after : progress[progress.length - 1].seq
    const hasMore = available.length > progress.length
    send(res, 200, {
      ok: true,
      childSessionId: child,
      parentSessionId: parent,
      forkPoint: inherited,
      turns: progress.length,
      entries: progress,
      cursor,
      hasMore,
      text: text.slice(0, MAX_TEXT),
      truncated: hasMore,
    })
  } catch (error) {
    send(res, 500, { ok: false, error: describe(error) })
  } finally {
    if (childHandle !== undefined) await childHandle.close().catch(() => {})
    if (parentHandle !== undefined) await parentHandle.close().catch(() => {})
  }
}

async function handleContext(ctx, req, res) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    send(res, 405, { ok: false, error: 'method not allowed' })
    return
  }
  if (!trusted(req)) {
    send(res, 403, { ok: false, error: 'untrusted request origin' })
    return
  }
  // A custom header cannot be set by a cross-site form or image, and a
  // cross-site fetch that sets it needs a preflight this server never grants.
  if (headerOf(req, 'x-side-chat') !== '1') {
    send(res, 403, { ok: false, error: 'missing request marker' })
    return
  }
  let body
  try {
    body = await readBody(req)
  } catch (error) {
    send(res, 400, { ok: false, error: describe(error) })
    return
  }
  const sessionId = body !== null && typeof body === 'object' ? body.sessionId : undefined
  const text = body !== null && typeof body === 'object' ? body.text : undefined
  const parent = body !== null && typeof body === 'object' ? body.parent : undefined
  if (!isSessionId(sessionId)) {
    send(res, 400, { ok: false, error: 'invalid session id' })
    return
  }
  if (parent !== undefined && !isSessionId(parent)) {
    send(res, 400, { ok: false, error: 'invalid parent session id' })
    return
  }
  if (typeof text !== 'string' || text.trim() === '') {
    send(res, 400, { ok: false, error: 'invalid text' })
    return
  }
  const agents = ctx.get('agents')
  if (agents === undefined || typeof agents.get !== 'function') {
    send(res, 503, { ok: false, error: 'the agent registry is not mounted' })
    return
  }
  const agent = agents.get(sessionId)
  if (agent === undefined || typeof agent.inject !== 'function') {
    send(res, 409, { ok: false, error: 'the session is not live; use the draft instead' })
    return
  }
  try {
    agent.inject({
      id: newMessageId(),
      role: 'user',
      content: [{ type: 'text', text: text.slice(0, MAX_TEXT) }],
      source: parent === undefined ? { kind: 'side-chat' } : { kind: 'side-chat', parent },
    })
    send(res, 200, { ok: true, sessionId })
  } catch (error) {
    send(res, 500, { ok: false, error: describe(error) })
  }
}

/**
 * Whether a request comes from this page, in the weakest sense worth enforcing.
 *
 * Not authentication — the GUI's own session is the only credential here. This
 * blocks the two things a hostile page can otherwise do to a localhost server:
 * drive it from another origin, or read its replies.
 *
 * @param req - Node request.
 * @returns {boolean} true when the request looks first-party.
 */
function trusted(req) {
  const site = headerOf(req, 'sec-fetch-site')
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false
  const origin = headerOf(req, 'origin')
  if (origin === undefined) return true
  const host = headerOf(req, 'host')
  if (host === undefined) return false
  return origin === `http://${host}` || origin === `https://${host}`
}

/**
 * Read one request header, case-insensitively, as a lowercase string.
 * @param req - Node request.
 * @param name - lower-case header name.
 * @returns {string | undefined} the header value.
 */
function headerOf(req, name) {
  const headers = req.headers
  if (headers === undefined || headers === null) return undefined
  const value = typeof headers.get === 'function' ? headers.get(name) : headers[name]
  return typeof value === 'string' ? value.toLowerCase() : undefined
}

/**
 * Parse a request URL into search params without throwing on junk.
 * @param req - Node request.
 * @returns {URLSearchParams | undefined} params, or undefined when unparseable.
 */
function queryOf(req) {
  try {
    return new URL(req.url || '/', 'http://localhost').searchParams
  } catch {
    return undefined
  }
}

/**
 * Whether a value can be a session id.
 * @param value - candidate.
 * @returns {boolean} true when it is a plausible id.
 */
function isSessionId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value)
}

/**
 * Read a JSON request body, refusing anything oversized before parsing it.
 * @param req - Node request.
 * @returns {Promise<unknown>} parsed body.
 */
async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('request body too large')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (raw === '') throw new Error('request body is empty')
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error('request body is not JSON')
  }
}

/**
 * Mint an identity for an injected message.
 *
 * The harness mints these with `randomUUID()`; matching that keeps injected
 * context indistinguishable in shape from anything the loop produces.
 *
 * @returns {string} a fresh id.
 */
function newMessageId() {
  const random = globalThis.crypto?.randomUUID
  if (typeof random === 'function') return random.call(globalThis.crypto)
  return `side-chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Walk the log backwards for the newest assistant answer with visible prose.
 * Exported for the host test; not part of any public contract.
 * @param events - stored session events, in seq order.
 * @returns the answer text and its turn, when one exists.
 */
/**
 * Extract one short progress line per assistant turn from a parent-log slice.
 *
 * The slice starts at the side chat's inherited prefix, so this is only the
 * main-line work that happened after the fork. User messages are deliberately
 * omitted: the question text already exists upstream, and a progress digest
 * should not replay the user's own instructions as if they were new.
 *
 * @param events - main-line events after the fork point.
 * @param [baseSeq] - sequence of the first event when an event has no seq.
 * @returns {{turn: number | null, seq: number, text: string}[]} newest-last progress entries.
 */
export function mainProgress(events, baseSeq = 0) {
  const rows = []
  const seenTurns = new Set()
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event === null || typeof event !== 'object' || event.type !== 'assistant/message') continue
    const data = event.data
    if (data === null || typeof data !== 'object') continue
    const blocks = contentOf(data)
    if (!Array.isArray(blocks)) continue
    const text = blocks
      .filter((block) => block !== null && typeof block === 'object' && isTextBlock(block) && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (text === '') continue
    const turn = typeof data.turn === 'number' ? data.turn : null
    const seq = Number.isSafeInteger(event.seq) ? event.seq : baseSeq + index
    const key = turn === null ? `seq:${seq}` : `turn:${turn}`
    if (seenTurns.has(key)) continue
    seenTurns.add(key)
    rows.push({ turn, seq, text: text.slice(0, MAX_TEXT) })
  }
  return rows
}
export function lastAnswer(events) {
  const from = Math.max(0, events.length - MAX_EVENTS_SCANNED)
  for (let index = events.length - 1; index >= from; index -= 1) {
    const event = events[index]
    if (event === null || typeof event !== 'object' || event.type !== 'assistant/message') continue
    const data = event.data
    if (data === null || typeof data !== 'object') continue
    const blocks = contentOf(data)
    if (!Array.isArray(blocks)) continue
    const text = blocks
      .filter((block) => block !== null && typeof block === 'object' && isTextBlock(block) && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (text === '') continue
    return { text, turn: typeof data.turn === 'number' ? data.turn : null }
  }
  return undefined
}

/**
 * Find the content blocks of an assistant message across the shapes the log uses.
 *
 * A stored `assistant/message` keeps its parts directly under `data.content`,
 * while the in-memory message nests them under `data.message.content`. Both are
 * read here: the log is the authority, and guessing one shape is what made
 * carry-back answer "no answer yet" for every real session.
 *
 * @param data - the event payload.
 * @returns the parts, when it has any.
 */
function contentOf(data) {
  if (Array.isArray(data.content)) return data.content
  const message = data.message
  if (message === null || typeof message !== 'object') return undefined
  return Array.isArray(message.content) ? message.content : undefined
}

/**
 * Whether one message part is prose.
 *
 * Persisted parts are tagged `type`; the in-memory message tags them `kind`.
 *
 * @param block - one message part.
 * @returns true when the part is text.
 */
function isTextBlock(block) {
  return block.type === 'text' || block.kind === 'text'
}

/**
 * Read a display title off a stored header without trusting its shape.
 * @param header - stored session header.
 * @returns the title, or an empty string.
 */
function titleOf(header) {
  const title = header === null || typeof header !== 'object' ? undefined : header.title
  return typeof title === 'string' ? title : ''
}

/**
 * Flatten an error into one readable line.
 * @param error - anything thrown.
 * @returns the message.
 */
function describe(error) {
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

/**
 * Write one JSON response.
 * @param res - Node response.
 * @param status - HTTP status code.
 * @param body - JSON-serializable body.
 */
function send(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}
