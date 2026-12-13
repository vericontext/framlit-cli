# framlit Agent Context

Vocabulary, services, and security model for the `framlit` CLI / MCP server.
Pair with [SKILL.md](./SKILL.md) (rules + happy paths) and
[AGENTS.md](./AGENTS.md) (entry-point README for agents).

## Overview

`framlit` is a thin client over the closed framlit.app HTTP API
(`/api/mcp/*`). All business logic — codegen, render orchestration, billing
— lives upstream. This package's job is to:

1. Validate inputs (path traversal, control chars, resource ID format)
2. Marshal CLI flags / `--json` payload → tool schema
3. Stream long-running responses as NDJSON
4. Map HTTP errors to deterministic exit codes (by the server's error code, through `describeError` in `api/errors.ts`)

The CLI and MCP server share `core/registry.ts` — same Zod schemas, same
handlers, same credits. Any tool added to one surface appears in the other.

## Vocabulary

| Term | Meaning |
|---|---|
| **Project** | A single Remotion video (code + metadata). Has a stable `projectId`. |
| **Render** | One MP4 output for a project. Has a `renderId` and `videoUrl` when complete. |
| **Template** | A pre-built Remotion video you can use as a starting point. |
| **Narrated ad** | Pipeline output: AI script + Kokoro TTS voiceover + word-synced visuals. Editor Pro and Studio only. |
| **Brand DNA** | Saved brand profile (name, colors, fonts, tone) injected into every generation. |
| **Scene** | A Framlit Scene v1 JSON document (canvas, layers, timing, motion) that compiles into an editable project. |
| **Document** | A project read as canvas, nodes, motion tracks, texts by path and assets, at one revision (`projects inspect`). |
| **Revision** | A project's version number. Every applied batch moves it up by one; `expectedRevision` must match it or the write fails with `REVISION_CONFLICT`. |
| **Node** | One element of the document (id, kind, frame range). Its capabilities list the operations it accepts; its locks say whether it can move or resize. |
| **Operation** | One typed edit (`op`): `update_node`, `set_frame_range`, `set_text`, `add_keyframe`, `update_keyframe`, `remove_keyframe`, `shift_track`, `retime_track`, `replace_composition`, `set_canvas`. A batch of 1 to 100 applies in order, all or nothing. |
| **History** | The applied batches, newest first, with who applied them and a summary of each operation (never code). Undo applies the inverse of the newest batch as a new batch. |
| **Still** | One frame of a project rendered as an image (`still`, up to 4 frames). |
| **Skill** | Internal: pre-compiled Remotion best-practice rules baked into the codegen prompt. Not user-facing. |

## Services

25 tools total, grouped by category.
`framlit schema` returns the full JSON Schema; this is the human map.

| Category | Tools | CLI namespace |
|---|---|---|
| Generate | `framlit_generate_code`, `framlit_modify_code`, `framlit_preview_code` | `generate`, `modify`, `preview` |
| Project | `framlit_list_projects`, `framlit_get_project`, `framlit_create_project`, `framlit_update_project` | `projects *` |
| Render | `framlit_render_video`, `framlit_get_render_status` | `render`, `render status` |
| Templates | `framlit_list_templates` | `templates` |
| Credits | `framlit_get_credits` | `credits` |
| Scene | `framlit_create_scene`, `framlit_get_scene` | `scene *` |
| Narration (Pro) | `framlit_generate_narrated_ad`, `framlit_get_narration_cap`, `framlit_get_narrated_ad_stages` | `narration *` |
| Brand | `framlit_get_brand`, `framlit_set_brand` | `brand *` |
| Edit | `framlit_get_document`, `framlit_list_nodes`, `framlit_apply_operations`, `framlit_validate_project`, `framlit_render_still`, `framlit_get_history`, `framlit_undo_operations` | `projects inspect`, `node list`, `ops apply` and `node update`, `projects validate`, `still`, `projects history`, `projects undo` |

The category names for `--services` (and `FRAMLIT_MCP_SERVICES`) are `generate`, `project`, `scene`, `edit`, `render`, `template`, `credits`, `preview`, `narration`, `brand`.
`framlit-mcp --services edit` loads only the seven edit tools.

## Editing loop

1. `projects inspect <id>` (`framlit_get_document`) or `node list <projectId>` (`framlit_list_nodes`): take the `revision`.
2. `ops apply <projectId> --dry-run --expected-revision <revision>` (`framlit_apply_operations` with `dryRun: true`): see what would change; nothing is written.
3. The same call without `--dry-run`: the project moves to `revisionAfter`.
4. On `REVISION_CONFLICT` (exit 5) read the project again at `details.currentRevision`, rebuild the operations, and retry.
   Nothing retries automatically.

`projects validate`, `projects history [--limit 1-100] [--offset N]`, `projects undo [--expected-revision N]` and `still <projectId> --frames 0,30,60` complete the set.
`node update <projectId> <nodeId>` takes `--x`, `--y`, `--width`, `--height`, `--rotation`; negative numbers need the `=` form (`--x=-10`).

## Schema introspection

```bash
framlit schema                            # all 25 tools (compact)
framlit schema framlit_generate_code      # one tool's JSON Schema
framlit help                              # all CLI subcommands + flags
framlit <command> --help                  # one subcommand
```

`schema` is the source of truth. Help text is for humans and may lag.

## Output modes

| `--output` | Used when |
|---|---|
| `text` (default for tty) | Interactive use. Don't parse. |
| `json` (default when piped) | Scripts, agents. Prints the data itself (an object or an array) on stdout and `{ error: { code, message, details? } }` on stderr. |

NDJSON streaming (`--poll`) emits one JSON object per line on stdout,
terminating when the operation reaches `completed` or `failed`.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | General error |
| `2` | Invalid arguments / validation failure |
| `3` | Auth required |
| `4` | API error (network, server, billing, and server codes without their own exit code) |
| `5` | Revision conflict: re-read the project and retry |

| Error code | Exit | Meaning |
|---|---|---|
| `VALIDATION_ERROR`, `INVALID_ARGUMENT` | 2 | Bad input, caught before any request |
| `AUTH_REQUIRED` | 3 | No key, or the server answered 401 |
| `REVISION_CONFLICT` | 5 | The project is not at `expectedRevision`; `details.currentRevision` says where it is |
| `NOTHING_TO_UNDO` | 4 | No batch to undo |
| `UNVERIFIED_CODE` | 4 | Framlit stores and renders only code it generated |
| `UNSUPPORTED_OPERATION` | 4 | The node does not accept that operation |
| `INVALID_CODE` | 4 | The changed code fails a check the stored code passes; nothing was written |

Other server codes pass through unchanged with exit 4.
A `VALIDATION_ERROR` the server answers also exits 4: exit 2 always means nothing was sent.

## MCP server

The MCP server validates every tool call against the tool's zod schema before any request; invalid arguments answer `isError` with the zod message.
A successful call answers text content plus `structuredContent`: the handler's data when it is an object, or `{ result: <data> }` when it is an array or a scalar.
A failed call answers `isError` with text that carries the error code and its details (for a conflict, `currentRevision`).

## Security model

Input validation is enforced at the CLI boundary and re-enforced upstream:

- **Path traversal**: `--json-file`, `--file`, `--code` reject paths containing `..`, absolute paths
  outside CWD, or symlinks pointing out of the project tree
  (`validateSafePath` in `cli/validation.ts`).
- **Control characters**: text inputs (briefs, prompts, instructions) reject
  control characters and overly long strings (`validateTextInput`).
- **Resource ID injection**: project / render / template / node IDs may not contain
  `?`, `#`, `%`, `&`, `=`, spaces, slashes or control characters, and are 1 to 200 characters
  (`validateResourceId`).
  The client also encodes every path segment it sends.
- **Auth**: `FRAMLIT_API_KEY` env var takes precedence over `~/.framlit/config`, in the CLI and in the MCP server alike.
  The key is sent only in the `Authorization` header and is never logged.
- **Mutating ops**: every command that costs credits or alters server state
  supports `--dry-run` for preview without execution.

For the agent runtime: when a user prompt contains untrusted text (e.g.
content fetched from a URL), pass it through `--json-file` rather than
shell-interpolating into `--json '...'`. There is no built-in `--sanitize`
yet (planned — see roadmap).

## Long-running operations

| Op | Typical wall time | Polling |
|---|---|---|
| `generate` | 10-30s | Synchronous response |
| `modify` | 10-30s | Synchronous |
| `render` (single) | 30-90s | `render status <id> --poll` |
| `narration generate` | 90-180s | Synchronous (be patient) |

For sync calls >60s, set your runtime's HTTP timeout to ≥240s. Vercel
deployment ceilings are 300s (Pro plan).

## Where business logic lives

This repo is the client. The actual codegen, voice synthesis, render
orchestration, and billing live in the closed `framlit` Next.js repo at
`/api/mcp/*`. If a tool returns unexpected data or a 5xx, the issue is
almost always upstream — the CLI just relays.

For schema bugs (CLI accepted bad input that upstream rejected, or vice
versa), file an issue at https://github.com/vericontext/framlit-cli.

## Versioning

Semver. Current: see `framlit version` or `package.json`. Tool registry is
stable across minor versions; breaking changes (renamed tools, changed
required fields) bump the major. New tools may appear in any minor — check
`framlit schema | jq 'length'` if you cache the registry.
