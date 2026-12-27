# AGENTS.md - dsh-subagent-opencode

Published as `@ddtcorex/dsh-subagent-opencode`. This is a Host side DSH bundle that contributes one external subagent provider. It has no client bundle and no service of its own beyond provider registration.

`CLAUDE.md` is a symlink to this file. Edit only `AGENTS.md`.

## Rules

- Never edit the DSH runtime source under the install prefix. Changes belong here or in a private profile patch.
- Keep absolute home paths, account names, credentials and client material out of this repository. The private profile supplies the local CLI path.
- Declare DSH 0.3.x and 0.4.x as a range, not exact pins: every `@deepseek-ai/dsh-*` peer and `engines.dsh` are `>=0.3.0-0 <0.5.0-0`, the cordis peer is `~4.2.0 || ~4.3.0`, and the schemastery peer is `~3.20.0 || ~3.21.0`. Never install from `latest` or `alpha`.
- The provider is external and one shot. Do not advertise start capabilities it cannot honor.
- Parse only the JSONL fields the provider consumes. Never forward tool payloads or raw stderr into a subagent result.
- Tests use an injected subprocess stub. A model call is not part of the local gate.

## Validation

Run from the repository root before calling a change done:

```bash
corepack pnpm verify
corepack pnpm test
corepack pnpm build
```

## Git workflow

No direct commits to `master`. Work on a feature branch, use conventional commit subjects, and open a pull request once the gates are green. Never merge or release without explicit approval.
