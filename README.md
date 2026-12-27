# @ddtcorex/dsh-subagent-opencode

An out-of-process subagent provider for DeepSeek Harness that runs one task through the OpenCode CLI.

The provider registers under the name `opencode`. It starts `opencode run` with JSONL output in the child working directory, keeps only the final text answer, and returns one terminal `SubagentRun`. It does not support follow-up messages, child presets, output schemas, or parent conversation history.

## Requirements

- Node.js `^24.22.3 || >=26.13.1`, pnpm ≥ 11.
- DSH 0.3.x and 0.4.x: every `@deepseek-ai/dsh-*` peer and `engines.dsh` are `>=0.3.0-0 <0.5.0-0`, the cordis peer is `~4.2.0 || ~4.3.0`, and the schemastery peer is `~3.20.0 || ~3.21.0`.

## Install

Install the exact version that matches the running harness, never a moving dist-tag. The bundle patch declares two Host rows: `subagent-opencode` and `tool-subagent-opencode`. The tool delegates through provider `opencode` with tool name `subagent_opencode`. The profile owner overrides the bare command default with the absolute CLI path in a private row.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `providerName` | `opencode` | Name registered on `ctx.subagents` |
| `command` | `opencode` | Executable resolved by the subprocess provider |
| `model` | unset | Optional OpenCode model id |
| `agent` | unset | Optional OpenCode agent id |
| `env` | `{}` | Explicit environment overrides for the child |
| `autoApprove` | `true` | Adds `--auto` to the child argv |
| `disposeGraceMs` | `3000` | Teardown grace, positive finite number |

## Validation

```bash
corepack pnpm verify
corepack pnpm test
corepack pnpm build
```

The tests use a stub child process. They do not call a model.
