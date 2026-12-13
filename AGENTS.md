# AGENTS.md

> README-for-AI for the **framlit** CLI / MCP server. If you are a human, see
> [README.md](./README.md) instead. This file is the entry point for coding
> agents (Claude Code, Cursor, GitHub Copilot, OpenAI Codex, Devin, etc.) that
> need to use `framlit` on a user's behalf.

## What framlit is

A command-line + MCP interface to [framlit.app](https://framlit.app), an
AI-powered Remotion video generator for e-commerce ads (TikTok / Reels /
YouTube). Naming convention follows `aws` / `gh` / `vercel` — `framlit`
the npm package IS the CLI tool; the web app it talks to is a separate
closed product. Same install ships two binaries from the same package:

- `framlit` — interactive + scriptable CLI
- `framlit-mcp` — MCP server (stdio JSON-RPC) for IDE agents

Every CLI command and every MCP tool maps to the **same** handler in
`src/core/handlers.ts` — so anything you can do in one surface, you can do in
the other.

## Setup

```bash
npm install -g framlit             # one binary, two protocols
export FRAMLIT_API_KEY=fml_xxx     # create at https://framlit.app/developers
framlit whoami                     # confirms key + plan + credits
```

`FRAMLIT_API_KEY` (env) overrides any `framlit login` config - prefer it for
CI, containers, and headless agents.
The MCP server reads the key the same way: `FRAMLIT_API_KEY` first, then the key `framlit login` saved to `~/.framlit/config`.
With neither it exits non-zero and names both ways to fix it.

## Rules of engagement (read before mutating)

1. **Always use `--dry-run` first** on mutating commands (`generate`, `modify`,
   `render`, `narration generate`, `scene create`, `brand set`, `projects update`,
   `projects undo`, `node update`, `still`).
   Returns the resolved payload + estimated cost without spending credits or hitting Lambda.
   Works without an API key.
   `ops apply --dry-run` is different: it asks the server what the batch would do (it needs a key) and writes nothing.
2. **Always use `--output json`** when you intend to parse the output. Auto-on
   when stdout is piped, but be explicit — text mode is for humans.
3. **Prefer `--json '<payload>'`** over bespoke flags. The JSON shape is the
   1:1 tool schema (`framlit schema <tool>`), so you only have to learn one
   surface. `--json -` reads from stdin; `--json-file <path>` reads from disk.
4. **Stream long-running ops with `--poll`** (NDJSON to stdout). Available on
   `render status`. Each line is a status frame; terminate when `status` is
   `completed` or `failed`.
5. **Confirm before overwriting.** `scene create --project <id>` replaces that
   project's video.
6. **Resolve IDs by listing** (`projects list`, `templates`).
   Never guess project / render / template IDs. They are validated as
   `[A-Za-z0-9_-]+` and bad values fail loudly.
7. **Respect rate limits.** Code-gen tools cost credits (`generate`,
   `modify`, `narration generate`). The user pays for
   every retry - fix prompts, don't loop.
8. **Edit with typed operations, not new code.** Read, dry run, apply, and on a conflict read again (see below).

## Discoverability

```bash
framlit help                       # full command reference
framlit schema                     # JSON Schema for every tool (25 tools)
framlit schema framlit_generate_code   # one tool's schema
framlit version                    # current package version
```

If you don't know a flag, hit `--help` on the subcommand or read `schema`.
Don't invent flags — `parseArgs` is non-strict, so unknown flags are silently
ignored, which means typos do not error out.

## Editing a project: read, dry run, apply, re-read

Seven tools in the `edit` category change a project with typed operations instead of regenerated code.
Every one costs 0 credits.

| Tool | CLI |
|---|---|
| `framlit_get_document` | `framlit projects inspect <id>` |
| `framlit_list_nodes` | `framlit node list <projectId>` |
| `framlit_apply_operations` | `framlit ops apply <projectId>`, `framlit node update <projectId> <nodeId>` |
| `framlit_validate_project` | `framlit projects validate <id>` |
| `framlit_render_still` | `framlit still <projectId> --frames 0,30,60` |
| `framlit_get_history` | `framlit projects history <id> [--limit 1-100] [--offset N]` |
| `framlit_undo_operations` | `framlit projects undo <id> [--expected-revision N]` |

The loop:

1. Read the project with `projects inspect` (or `node list`) and take its `revision`.
2. Send the batch with `ops apply --dry-run --expected-revision <revision>`.
   The server answers what would change (`dryRun: true`, `revisionBefore`) and writes nothing.
3. Send the same batch without `--dry-run` and with the same `--expected-revision`.
   The project moves to `revisionAfter`.
4. If it fails with `REVISION_CONFLICT` (exit 5), someone else changed the project.
   `error.details.currentRevision` is where it is now.
   Read it again, rebuild the operations for what you see, and retry at that revision.
   Never resend the old batch blindly; neither the CLI nor the MCP server retries for you.

```bash
framlit projects inspect "$PROJECT" --output json | jq -r .revision
framlit ops apply "$PROJECT" --file ops.json --expected-revision 7 --dry-run --output json
framlit ops apply "$PROJECT" --file ops.json --expected-revision 7 --output json
framlit node update "$PROJECT" headline --x=-10 --y 40 --expected-revision 8
framlit projects history "$PROJECT" --limit 2 --output json
framlit projects undo "$PROJECT" --expected-revision 9
```

- `ops apply` takes `--file <ops.json>`, `--json '<ops>'` or `--json -` (stdin): an array of operations, or an object with an `operations` array (the `framlit_apply_operations` arguments work as they are).
- The ten operations (`op`): `update_node`, `set_frame_range`, `set_text`, `add_keyframe`, `update_keyframe`, `remove_keyframe`, `shift_track`, `retime_track`, `replace_composition`, `set_canvas`.
  Only send an op a node lists in its capabilities; locked nodes accept none.
- `node update` sends one `update_node` with the patch flags `--x`, `--y`, `--width`, `--height`, `--rotation`.
  Negative numbers need the `=` form: `--x=-10`.
- Without `--expected-revision`, `ops apply` and `node update` read the current revision first and say on stderr which one they used.
  `projects undo` without it undoes the newest batch whatever the revision.
- `--expected-revision` also works on `projects update` (with `--code`) and `scene create --project`.
- `still` renders 1 to 4 frames, each below the canvas `durationInFrames`.
  It costs no credits but each still is a render on Framlit's side, and the free plan watermarks it.

## Output / exit-code contract

| Mode | Format |
|---|---|
| `--output text` (default for tty) | Human prose. Don't parse. |
| `--output json` (default when piped) | The data itself on stdout (an object or an array), for example `jq -r .revision` |
| Error in JSON mode | `{ error: { code, message, details? } }` on **stderr** |

Exit codes - script reliably on these:

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | General error |
| `2` | Invalid arguments / validation failure |
| `3` | Auth required (no API key, expired session) |
| `4` | API error (network, server, billing, and server codes without their own exit code) |
| `5` | Revision conflict: re-read the project and retry |

Error codes (`error.code`) you should expect:

| Code | Exit | Meaning |
|---|---|---|
| `VALIDATION_ERROR`, `INVALID_ARGUMENT` | 2 | Bad input, caught before any request |
| `AUTH_REQUIRED` | 3 | No key, or the server answered 401 |
| `REVISION_CONFLICT` | 5 | The project is not at `expectedRevision`; `details.currentRevision` says where it is |
| `NOTHING_TO_UNDO` | 4 | The project has no batch to undo |
| `UNVERIFIED_CODE` | 4 | Framlit stores and renders only code it generated; send `generate` / `modify` output unchanged |
| `UNSUPPORTED_OPERATION` | 4 | The node does not accept that operation (see its capabilities); `details.node` and `details.operation` name it |
| `INVALID_CODE` | 4 | The changed code fails a check the stored code passes; nothing was written |
| `NOT_FOUND`, `RATE_LIMITED`, `INSUFFICIENT_CREDITS`, `API_ERROR` | 4 | Missing resource, too many requests, out of credits, network or server failure |

Any other server code is passed through unchanged with exit 4.
A `VALIDATION_ERROR` the server answers (for example a still frame past the end) also exits 4: exit 2 always means nothing was sent.

## Costs (credits)

See `framlit credits` for current balance. Costs are stable but check
`framlit schema <tool>` for the canonical number per tool.

| Surface | Credits |
|---|---|
| `generate`, `modify` | 1 each |
| `narration generate` | 3 (Pro only, 1 monthly slot) |
| Everything else (list/get/render/scene/cap/brand/edit) | 0 |

`still` charges no credits but costs a render on Framlit's side; ask only for the frames you need.

## Codebase layout (if you're editing framlit-cli itself)

```
src/
  index.ts                Package entry point: starts the MCP server
  version.ts              VERSION read from package.json
  api/
    client.ts             HTTP client -> framlit.app/api/mcp/*
    errors.ts             FramlitApiError + describeError (shared by CLI and MCP)
  core/
    handlers.ts           Shared business logic - both CLI + MCP call this
    registry.ts           Tool definitions (name, description, schema, handler, credits, category)
    schemas.ts            Zod input schemas, including the typed operations
  cli/
    index.ts              Command dispatcher (parseArgs)
    commands/             login, whoami, logout, narration, brand, scene, node, ops, still
    config.ts             ~/.framlit/config loader (the MCP server uses it too)
    output.ts             JSON / text / NDJSON formatters
    field-mask.ts         --fields projection
    validation.ts         validateResourceId, validateSafePath, etc.
    exit-codes.ts         EXIT.* constants + exitCodeForError
  mcp/server.ts           MCP stdio server (createMcpServer, resolveApiKey, startMcpServer)
tests/                    Vitest - 196 tests, 9 files
```

Adding a new tool:

1. Define the Zod input schema in `core/schemas.ts`
2. Implement the handler in `core/handlers.ts`
3. Add the registry entry (name, description, schema, handler, credits, category) in `core/registry.ts`
4. Wire a CLI subcommand in `cli/commands/<name>.ts`
5. Bump the tool count in `tests/registry.test.ts`

The MCP server picks up new tools automatically - same registry.
It validates arguments with the tool's zod schema before calling the handler.
A successful call answers text content plus `structuredContent`: the handler's data when it is an object, or `{ result: <data> }` when the data is an array or a scalar.
A failed call answers `isError` with text that carries the error code and details.

## Style

- TypeScript strict, `.js` import suffix in source (NodeNext; the build is CommonJS).
- No `any` — use `unknown` + narrow.
- No `console.log` for user output — use `formatOutput` (handles json/text mode).
- Errors: throw `ValidationError` for user-facing input problems, otherwise
  let it propagate to the dispatcher's `try/catch`, which classifies it with `describeError`
  (by the server's code, never by message text) and maps the code to an exit code.
- Never log API keys.
  `FramlitClient` sends the key only in the `Authorization` header and never logs it.

## Verify before commit

```bash
npm run build && npm test          # tsc + 196 vitest tests in 9 files must pass
npm run lint                       # eslint
```

`prepublishOnly` runs both - `npm publish` will fail if either does.
CI (`.github/workflows/ci.yml`) runs `npm ci`, lint, build and test on Node 20 for every push and pull request.

## Related docs

- [README.md](./README.md) — human-facing quickstart
- [SKILL.md](./SKILL.md) — agent invariants + happy-path patterns
- [CONTEXT.md](./CONTEXT.md) — vocabulary, services, security model
- Upstream business logic lives in the closed `framlit` repo at
  `/api/mcp/*`. This package is a thin client.
