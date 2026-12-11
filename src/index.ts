import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subprocess'
import {
  assertPositiveFinite,
  assertUsableCwd,
  NO_START_CAPABILITIES,
  settleRunResult,
  subprocessRunHandle,
  type ResolvedSubagentStartRequest,
  type SubagentCapabilities,
  type SubagentRun,
} from '@deepseek-ai/dsh-subagent'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import z from '@deepseek-ai/schemastery'
import { startOpenCodeRun, type RunDeps } from './run.js'

export const name = 'subagent-opencode'
export const inject = ['subagents', 'subprocess']

const DEFAULT_PROVIDER_NAME = 'opencode'
const DEFAULT_COMMAND = 'opencode'
const DEFAULT_DISPOSE_GRACE_MS = 3000

export interface Config {
  providerName?: string
  command?: string
  model?: string
  agent?: string
  env?: Record<string, string>
  autoApprove?: boolean
  disposeGraceMs?: number
}

export const Config: z<Config> = z.object({
  providerName: z.string().min(1).default(DEFAULT_PROVIDER_NAME),
  command: z.string().min(1).default(DEFAULT_COMMAND),
  model: z.string().min(1),
  agent: z.string().min(1),
  env: z.dict(z.string()).default({}),
  autoApprove: z.boolean().default(true),
  disposeGraceMs: z.number().default(DEFAULT_DISPOSE_GRACE_MS),
})

type ResolvedConfig = Omit<Required<Config>, 'model' | 'agent'> & Pick<Config, 'model' | 'agent'>

export interface SubagentProviderLike {
  readonly name: string
  readonly capabilities: SubagentCapabilities
  readonly inheritsParentContext: boolean
  start(request: ResolvedSubagentStartRequest): Promise<SubagentRun>
}

class OpenCodeProvider implements SubagentProviderLike {
  readonly capabilities: SubagentCapabilities = NO_START_CAPABILITIES
  readonly inheritsParentContext = false

  constructor(
    readonly name: string,
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
  ) {}

  async start(request: ResolvedSubagentStartRequest): Promise<SubagentRun> {
    const deps: RunDeps = {
      spawn: spawnSpec => this.ctx.subprocess.spawn(spawnSpec as never) as never,
      assertUsableCwd,
      settleRunResult,
      subprocessRunHandle,
      brandString: brandString as <T>(value: string) => T,
      randomUUID,
    }
    return await startOpenCodeRun({ ...request, ...this.config }, deps)
  }
}

export function apply(ctx: Context, config: Config): void {
  const resolved: ResolvedConfig = {
    providerName: config.providerName ?? DEFAULT_PROVIDER_NAME,
    command: config.command ?? DEFAULT_COMMAND,
    ...config.model === undefined ? {} : { model: config.model },
    ...config.agent === undefined ? {} : { agent: config.agent },
    env: config.env ?? {},
    autoApprove: config.autoApprove ?? true,
    disposeGraceMs: config.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS,
  }
  assertPositiveFinite('subagent-opencode', 'disposeGraceMs', resolved.disposeGraceMs)
  if (resolved.disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`subagent-opencode: disposeGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  ctx.subagents.registerProvider(new OpenCodeProvider(resolved.providerName, ctx, resolved))
}
