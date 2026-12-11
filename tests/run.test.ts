import { describe, expect, it, vi } from 'vitest'
import { assertUsableCwd, settleRunResult, subprocessRunHandle } from '@deepseek-ai/dsh-subagent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { startOpenCodeRun, type RunDeps, type SpawnCall, type SpawnHandle } from '../src/run.ts'

interface TextBlock { type: 'text'; text: string }

function textPrompt(text = 'Reply OK'): TextBlock[] {
  return [{ type: 'text', text }]
}

function makeSpawn(lines: string[], exitCode = 0, signal: string | null = null) {
  const calls: SpawnCall[] = []
  const terminate = vi.fn(async () => {})
  const spawn = async (call: SpawnCall): Promise<SpawnHandle> => {
    calls.push(call)
    return {
      done: Promise.resolve({ exitCode, signal }),
      collected: {
        stdout: { readFrom: () => ({ text: lines.join('\n'), nextOffset: 0, lossy: false }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
      terminate,
      waitForExit: async () => {},
    }
  }
  return { spawn, calls, terminate }
}

function makeDeps(spawn: RunDeps['spawn']): RunDeps {
  return {
    spawn,
    assertUsableCwd,
    settleRunResult,
    subprocessRunHandle,
    brandString: brandString as <T>(value: string) => T,
    randomUUID: () => '11111111-1111-4111-8111-111111111111',
  }
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    cwd: process.cwd(),
    prompt: textPrompt(),
    signal: new AbortController().signal,
    parent: {} as never,
    ...overrides,
  } as Parameters<typeof startOpenCodeRun>[0]
}

const stop = (text: string, reason = 'stop') => JSON.stringify({ type: 'step_finish', reason, text })

describe('OpenCode child runner', () => {
  it('spawns the pinned argv, cwd and injected env for a text prompt', async () => {
    const { spawn, calls } = makeSpawn([
      JSON.stringify({ type: 'text', text: 'Reply OK' }),
      stop('Reply OK'),
    ])
    const run = await startOpenCodeRun(request({ env: { FOO: 'bar' } }), makeDeps(spawn))
    const result = await run.result
    expect(result.stopReason).toBe('completed')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.argv).toEqual(['opencode', 'run', '--format', 'json', '--archived', '--standalone', '--auto', 'Reply OK'])
    expect(calls[0]?.cwd).toBe(process.cwd())
    expect(calls[0]?.env).toEqual({ FOO: 'bar' })
    expect(calls[0]?.graceMs).toBe(3000)
    expect((result.output as TextBlock[])[0]?.text).toBe('Reply OK')
  })

  it('adds model and agent flags when configured', async () => {
    const { spawn, calls } = makeSpawn([stop('ok')])
    await startOpenCodeRun(request({ model: 'deepseek-v4', agent: 'plan', env: {} }), makeDeps(spawn))
    expect(calls[0]?.argv).toEqual([
      'opencode', 'run', '--format', 'json', '--archived', '--standalone',
      '--model', 'deepseek-v4', '--agent', 'plan', '--auto', 'Reply OK',
    ])
  })

  it('reads text and stop reason from real OpenCode part payloads', async () => {
    const { spawn } = makeSpawn([
      JSON.stringify({ type: 'text', part: { type: 'text', text: 'REAL_OK' } }),
      JSON.stringify({ type: 'step_finish', part: { type: 'step-finish', reason: 'stop', text: 'REAL_OK' } }),
    ])
    const run = await startOpenCodeRun(request(), makeDeps(spawn))
    const result = await run.result
    expect(result.stopReason).toBe('completed')
    expect((result.output as TextBlock[])[0]?.text).toBe('REAL_OK')
  })

  it('maps an error event to error without forwarding tool payloads', async () => {
    const huge = 'x'.repeat(5000)
    const { spawn } = makeSpawn([
      JSON.stringify({ type: 'tool_use', name: 'bash', input: { command: 'secret' } }),
      JSON.stringify({ type: 'error', error: huge }),
    ])
    const run = await startOpenCodeRun(request(), makeDeps(spawn))
    const result = await run.result
    expect(result.stopReason).toBe('error')
    expect(JSON.stringify(result)).not.toContain('secret')
    expect(Buffer.byteLength(result.diagnostic ?? '')).toBeLessThanOrEqual(4096)
  })

  it('maps a nonzero exit to error', async () => {
    const { spawn } = makeSpawn([stop('partial')], 7)
    const run = await startOpenCodeRun(request(), makeDeps(spawn))
    const result = await run.result
    expect(result.stopReason).toBe('error')
  })

  it('maps explicit disposal to aborted and disposes idempotently', async () => {
    let finish!: () => void
    const done = new Promise<{ exitCode: number | null; signal: string | null }>(resolve => {
      finish = () => resolve({ exitCode: null, signal: 'SIGTERM' })
    })
    const terminate = vi.fn(() => { finish() })
    const spawn = vi.fn(async (): Promise<SpawnHandle> => ({
      done,
      collected: {
        stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
      terminate,
      waitForExit: async () => true,
    }))
    const run = await startOpenCodeRun(request(), makeDeps(spawn))
    await run.dispose()
    const result = await run.result
    expect(result.stopReason).toBe('aborted')
    await run.dispose()
    await run.dispose()
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('lets an activated child finish when the parent request signal aborts', async () => {
    const controller = new AbortController()
    const { spawn, terminate } = makeSpawn([
      JSON.stringify({ type: 'text', text: 'late OK' }),
      stop('late OK'),
    ])
    const run = await startOpenCodeRun(request({ signal: controller.signal }), makeDeps(spawn))
    controller.abort()
    const result = await run.result
    expect(result.stopReason).toBe('completed')
    expect(terminate).not.toHaveBeenCalled()
  })

  it('reports an abnormal process termination in the diagnostic', async () => {
    const { spawn } = makeSpawn([], 0, 'SIGTERM')
    const run = await startOpenCodeRun(request(), makeDeps(spawn))
    const result = await run.result
    expect(result.stopReason).toBe('error')
    expect(result.diagnostic).toContain('SIGTERM')
  })

  it('reports a subprocess rejection in the diagnostic', async () => {
    const spawn = async (): Promise<SpawnHandle> => ({
      done: Promise.reject(new Error('spawn exploded')),
      collected: {
        stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
      terminate: vi.fn(async () => {}),
      waitForExit: async () => {},
    })
    const run = await startOpenCodeRun(request(), makeDeps(spawn))
    const result = await run.result
    expect(result.stopReason).toBe('error')
    expect(result.diagnostic).toContain('spawn exploded')
  })

  it('reports a non-stop step finish reason in the diagnostic', async () => {
    const { spawn } = makeSpawn([
      JSON.stringify({ type: 'text', text: 'partial' }),
      JSON.stringify({ type: 'step_finish', reason: 'error', text: 'partial' }),
    ])
    const run = await startOpenCodeRun(request(), makeDeps(spawn))
    const result = await run.result
    expect(result.stopReason).toBe('error')
    expect(result.diagnostic).toContain('error')
  })

  it('rejects a non text prompt before spawn', async () => {
    const { spawn, calls } = makeSpawn([])
    await expect(startOpenCodeRun(
      request({ prompt: [{ type: 'image', data: 'x' }] }),
      makeDeps(spawn),
    )).rejects.toThrow(/text/)
    expect(calls).toHaveLength(0)
  })

  it('rejects a relative cwd before spawn', async () => {
    const { spawn, calls } = makeSpawn([])
    await expect(startOpenCodeRun(
      request({ cwd: 'relative/path' }),
      makeDeps(spawn),
    )).rejects.toMatchObject({ name: 'SubagentError', code: 'INVALID_CWD' })
    expect(calls).toHaveLength(0)
  })
})
