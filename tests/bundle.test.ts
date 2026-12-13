import { readFileSync } from 'node:fs'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { apply, Config, inject, name, type SubagentProviderLike } from '../src/index.ts'

function mockCtx() {
  const providers: SubagentProviderLike[] = []
  return {
    ctx: {
      subagents: { registerProvider: (provider: SubagentProviderLike) => providers.push(provider) },
      subprocess: { spawn: vi.fn() },
      logger: { warn: vi.fn() },
    },
    providers,
  }
}

describe('OpenCode subagent bundle', () => {
  it('declares the host plugin name and injections', () => {
    expect(name).toBe('subagent-opencode')
    expect(inject).toEqual(['subagents', 'subprocess'])
  })

  it('registers one external one shot provider under the bare id', () => {
    const { ctx, providers } = mockCtx()
    apply(ctx as never, Config({}))
    expect(providers).toHaveLength(1)
    expect(providers[0]?.name).toBe('opencode')
    expect(providers[0]?.inheritsParentContext).toBe(false)
    expect(providers[0]?.capabilities).toEqual({
      agentOptions: false,
      agentPreset: false,
      outputSchema: false,
      depthLimit: false,
    })
  })

  it('applies the documented defaults', () => {
    const defaults = Config({}) as Record<string, unknown>
    expect(defaults.providerName).toBe('opencode')
    expect(defaults.command).toBe('opencode')
    expect(defaults.env).toEqual({})
    expect(defaults.autoApprove).toBe(true)
    expect(defaults.disposeGraceMs).toBe(3000)
  })

  it('rejects a non positive dispose grace', () => {
    const { ctx } = mockCtx()
    expect(() => apply(ctx as never, { ...Config({}), disposeGraceMs: 0 })).toThrow(/disposeGraceMs/)
  })

  it('rejects negative, non finite and overwide dispose grace', () => {
    const { ctx } = mockCtx()
    for (const disposeGraceMs of [-1, Number.NaN, Number.POSITIVE_INFINITY, MAX_TIMER_DELAY_MS + 1]) {
      expect(() => apply(ctx as never, { ...Config({}), disposeGraceMs })).toThrow(/disposeGraceMs/)
    }
  })

  it('declares both host rows with the pinned tool config', () => {
    const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
    const rows = parse(patch) as Array<{
      insert: Array<{ id: string; name: string; config?: Record<string, unknown> }>
    }>
    expect(rows).toHaveLength(1)
    expect(rows[0]?.insert.map(row => row.id)).toEqual(['subagent-opencode', 'tool-subagent-opencode'])
    const provider = rows[0]?.insert[0]
    const tool = rows[0]?.insert[1]
    expect(provider?.name).toBe('@ddtcorex/dsh-subagent-opencode')
    expect(provider?.config).toEqual({ command: 'opencode' })
    expect(tool?.config).toEqual({
      provider: 'opencode',
      toolName: 'subagent_opencode',
      maxDepth: 'provider-managed',
    })
    expect(patch).not.toMatch(/\/home\//)
  })
})

describe('runtime compatibility', () => {
  it('declares engines.dsh on the same line as the exact dsh peers', () => {
    // The host refuses the whole bundle when engines.dsh misses the runtime, so a
    // peer bump that leaves this range behind disables the plugin at boot.
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(pkg.engines.dsh).toBe(`^${pkg.peerDependencies['@deepseek-ai/dsh-brand']}`)
  })
})
