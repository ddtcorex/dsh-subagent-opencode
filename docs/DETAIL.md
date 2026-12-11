# OpenCode subagent

This bundle adds an external one shot subagent provider named `opencode` and a matching delegation tool named `subagent_opencode`.

Each delegation starts `opencode run` in the child working directory with JSONL output. The provider keeps the final text answer, maps a clean stop to a completed run, and maps a child error or nonzero exit to an error run. Tool payloads and raw stderr are never forwarded to the parent.

The profile owner supplies the absolute CLI path in the private Host row. The published default is the bare command name, so no machine specific path is shipped in the package.

OpenCode children cannot accept follow-up messages, child presets, output schemas, or parent conversation history. Use an in-process DSH provider when those capabilities are required.
