import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import type {
  ResolvedSubagentStartRequest,
  SubagentResult,
  SubagentRun,
} from '@deepseek-ai/dsh-subagent'

const MAX_STDOUT_BYTES = 1024 * 1024
const MAX_STDERR_BYTES = 64 * 1024

interface TextBlock { type: 'text'; text: string }

interface OpenCodeEvent {
  type?: string
  text?: unknown
  error?: unknown
  reason?: unknown
  part?: {
    text?: unknown
    error?: unknown
    reason?: unknown
  }
}

type OpenCodeEventField = 'text' | 'error' | 'reason'

function eventValue(event: OpenCodeEvent, field: OpenCodeEventField): unknown {
  const direct = event[field]
  return direct === undefined ? event.part?.[field] : direct
}

export type SpawnCall = SubprocessSpawnSpec

export type SpawnHandle = Pick<SubprocessHandle, 'done' | 'collected' | 'terminate' | 'waitForExit'>

export type SpawnFn = (call: SpawnCall) => Promise<SpawnHandle>

export interface RunDeps {
  spawn: SpawnFn
  assertUsableCwd(prefix: string, label: string, cwd: string): string
  settleRunResult(parts: Parameters<typeof import('@deepseek-ai/dsh-subagent').settleRunResult>[0]): Promise<SubagentResult>
  subprocessRunHandle(parts: Parameters<typeof import('@deepseek-ai/dsh-subagent').subprocessRunHandle>[0]): SubagentRun
  brandString<T>(value: string): T
  randomUUID(): string
}

export interface OpenCodeRunConfig {
  command?: string
  model?: string
  agent?: string
  env?: Record<string, string>
  autoApprove?: boolean
  disposeGraceMs?: number
}

export type OpenCodeStartRequest = ResolvedSubagentStartRequest & OpenCodeRunConfig

function extractPrompt(request: OpenCodeStartRequest): string {
  const blocks = request.prompt as Array<{ type: string; text?: string }>
  if (blocks.some(block => block.type !== 'text' || typeof block.text !== 'string')) {
    throw new Error('subagent-opencode: prompt must contain text blocks only')
  }
  return blocks.map(block => block.text as string).join('\n')
}

function parseEvents(stdout: string): OpenCodeEvent[] {
  const events: OpenCodeEvent[] = []
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue
    try {
      const value: unknown = JSON.parse(line)
      if (typeof value === 'object' && value !== null) events.push(value as OpenCodeEvent)
    } catch {
      // A partial line is not a protocol event.
    }
  }
  return events
}

export async function startOpenCodeRun(request: OpenCodeStartRequest, deps: RunDeps): Promise<SubagentRun> {
  if (request.signal.aborted) {
    throw new Error('subagent-opencode: request was aborted before startup')
  }
  const cwd = deps.assertUsableCwd('subagent-opencode', 'child cwd', request.cwd)
  const prompt = extractPrompt(request)
  const argv = [request.command ?? 'opencode', 'run', '--format', 'json', '--archived', '--standalone']
  if (request.model) argv.push('--model', request.model)
  if (request.agent) argv.push('--agent', request.agent)
  if (request.autoApprove !== false) argv.push('--auto')
  argv.push(prompt)

  const graceMs = request.disposeGraceMs ?? 3000
  const runController = new AbortController()
  const spawnPromise = deps.spawn({
    argv,
    cwd,
    env: request.env ?? {},
    signal: runController.signal,
    graceMs,
    stdio: { stdin: 'ignore', stdout: { maxBytes: MAX_STDOUT_BYTES }, stderr: { maxBytes: MAX_STDERR_BYTES } },
  })

  let cancelled = false
  let output: TextBlock[] = []
  let diagnostic: string | undefined
  let termination: Promise<void> | undefined

  const terminateChild = (): Promise<void> => {
    termination ??= spawnPromise.then(handle => { handle.terminate() }).catch(() => {})
    return termination
  }

  const onAbort = (): void => {
    cancelled = true
    void terminateChild()
  }
  const requestCancel = (): void => {
    cancelled = true
    if (!runController.signal.aborted) {
      runController.abort(new Error('subagent-opencode: run cancelled locally'))
    }
  }

  const attempt = async (): Promise<SubagentResult> => {
    try {
      const handle = await spawnPromise
      const { exitCode, signal: exitSignal } = await handle.done
      const events = parseEvents(handle.collected.stdout?.readFrom(0).text ?? '')
      const textEvents = events.filter(
        event => (event.type === 'text' || event.type === 'step_finish') && typeof eventValue(event, 'text') === 'string',
      )
      const lastEvent = textEvents.at(-1)
      const lastText = lastEvent === undefined ? undefined : eventValue(lastEvent, 'text') as string
      output = lastText === undefined ? [] : [{ type: 'text', text: lastText }]
      const errorEvent = events.find(event => event.type === 'error')
      const stepFinish = events.slice().reverse().find(event => event.type === 'step_finish')
      const processFault = exitCode !== 0 || exitSignal !== null
        ? `subagent-opencode: child exited with code ${String(exitCode)} signal ${String(exitSignal)}`
        : undefined
      const completed = exitCode === 0 && exitSignal === null && errorEvent === undefined
        && (stepFinish === undefined ? false : eventValue(stepFinish, 'reason') === 'stop')
      const finishFault = completed || stepFinish === undefined
        ? undefined
        : `subagent-opencode: step finish reason ${String(eventValue(stepFinish, 'reason') ?? 'unknown')}`
      diagnostic = errorEvent !== undefined
        ? String(eventValue(errorEvent, 'error') ?? 'OpenCode child error')
        : processFault ?? finishFault
      return {
        output,
        ...diagnostic === undefined ? {} : { diagnostic },
        stopReason: completed ? 'completed' : 'error',
      }
    } catch (error) {
      diagnostic = `subagent-opencode: child attempt failed: ${error instanceof Error ? error.message : String(error)}`
      throw error
    }
  }

  const result = deps.settleRunResult({
    attempt,
    collectOutput: () => output,
    collectDiagnostic: () => diagnostic,
    cancelled: () => cancelled,
    signal: runController.signal,
    onAbort,
  })

  return deps.subprocessRunHandle({
    id: deps.brandString<SessionId>(deps.randomUUID()),
    result,
    signal: runController.signal,
    onAbort,
    requestCancel,
    teardown: async () => {
      await terminateChild()
      const handle = await spawnPromise
      await handle.waitForExit()
    },
  })
}
