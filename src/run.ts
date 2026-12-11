import type { SessionId } from '@deepseek-ai/dsh-session'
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
}

export interface SpawnCall {
  command: string
  argv: string[]
  cwd: string
  env: Record<string, string>
  signal: AbortSignal
  graceMs: number
  stdio: { stdin: 'ignore'; stdout: { maxBytes: number }; stderr: { maxBytes: number } }
}

export interface SpawnHandle {
  done: Promise<{ exitCode: number | null; signal: string | null }>
  collected: {
    stdout?: { readFrom(offset: number): string }
    stderr?: { readFrom(offset: number): string }
  }
  terminate(): Promise<void>
  waitForExit(): Promise<void>
}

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
  const cwd = deps.assertUsableCwd('subagent-opencode', 'child cwd', request.cwd)
  const prompt = extractPrompt(request)
  const argv = ['run', '--format', 'json', '--archived', '--standalone']
  if (request.model) argv.push('--model', request.model)
  if (request.agent) argv.push('--agent', request.agent)
  if (request.autoApprove !== false) argv.push('--auto')
  argv.push(prompt)

  const graceMs = request.disposeGraceMs ?? 3000
  const spawnPromise = deps.spawn({
    command: request.command ?? 'opencode',
    argv,
    cwd,
    env: request.env ?? {},
    signal: request.signal,
    graceMs,
    stdio: { stdin: 'ignore', stdout: { maxBytes: MAX_STDOUT_BYTES }, stderr: { maxBytes: MAX_STDERR_BYTES } },
  })

  let cancelled = false
  let output: TextBlock[] = []
  let diagnostic: string | undefined
  let termination: Promise<void> | undefined

  const terminateChild = (): Promise<void> => {
    termination ??= spawnPromise.then(handle => handle.terminate()).catch(() => {})
    return termination
  }

  const onAbort = (): void => {
    cancelled = true
    void terminateChild()
  }
  request.signal.addEventListener('abort', onAbort, { once: true })
  if (request.signal.aborted) onAbort()

  const attempt = async (): Promise<SubagentResult> => {
    const handle = await spawnPromise
    const { exitCode } = await handle.done
    const events = parseEvents(handle.collected.stdout?.readFrom(0) ?? '')
    const textEvents = events.filter(
      event => (event.type === 'text' || event.type === 'step_finish') && typeof event.text === 'string',
    )
    const lastText = textEvents.at(-1)?.text as string | undefined
    output = lastText === undefined ? [] : [{ type: 'text', text: lastText }]
    const errorEvent = events.find(event => event.type === 'error')
    diagnostic = errorEvent === undefined
      ? undefined
      : String(errorEvent.error ?? 'OpenCode child error')
    const completed = exitCode === 0 && errorEvent === undefined
      && events.some(event => event.type === 'step_finish' && event.reason === 'stop')
    return {
      output,
      ...diagnostic === undefined ? {} : { diagnostic },
      stopReason: completed ? 'completed' : 'error',
    }
  }

  const result = deps.settleRunResult({
    attempt,
    collectOutput: () => output,
    collectDiagnostic: () => diagnostic,
    cancelled: () => cancelled,
    signal: request.signal,
    onAbort,
  })

  return deps.subprocessRunHandle({
    id: deps.brandString<SessionId>(deps.randomUUID()),
    result,
    signal: request.signal,
    onAbort,
    requestCancel: () => { cancelled = true },
    teardown: async () => {
      await terminateChild()
      const handle = await spawnPromise
      await handle.waitForExit()
    },
  })
}
