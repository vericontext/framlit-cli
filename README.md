# framlit

> **`framlit`** is the **command-line + MCP server** for the Framlit AI video
> ad platform (web app at https://framlit.app). Same naming convention as
> `aws` / `gh` / `vercel` — the brand IS the CLI tool. The web app is a
> separate, closed product; this npm package only talks to its public
> `/api/mcp/*` endpoints. MIT licensed, PRs welcome.

CLI for [Framlit](https://framlit.app) — AI-powered video generation. Generate
Remotion videos from your terminal, edit them as JSON scenes, and render via
AWS Lambda. Ships an MCP server for Claude / Cursor / VS Code on the side.

```bash
npm install -g framlit
framlit login
framlit generate "Logo animation with rotating text"
```

## Why a CLI

The CLI is the canonical surface for everything programmatic: CI pipelines,
cron jobs, scripted renders, and coding agents that design videos as JSON.
The web app handles visual editing; the CLI handles everything you want to
automate.

- **Composable**: every command supports `--output json` (auto when piped) +
  `--json '<payload>'` for raw JSON-RPC-style input.
- **Streamable**: long-running calls (`render status --poll`)
  emit NDJSON status frames you can pipe through `jq`.
- **Safe to script**: every mutating command supports `--dry-run`. Strict
  input validation rejects path traversal, control chars, ID injection.
- **Self-describing**: `framlit schema` returns JSON Schema for every tool —
  no man pages to scrape.
- **One binary, two protocols**: same install (`npm i -g framlit`) ships
  both the `framlit` CLI and the `framlit-mcp` server.

## Install

```bash
# Prerequisites: Node 18+

npm install -g framlit
framlit login                  # opens browser, saves ~/.framlit/config
framlit whoami                 # email · plan · credits
```

Or set an env var (precedence over `framlit login` — handy for CI / containers):

```bash
export FRAMLIT_API_KEY=fml_xxx  # create at https://framlit.app/developers
```

## Commands

```bash
# Generate / modify
framlit generate "Product demo with fade-in text" --format portrait
framlit modify --code ./video.tsx --instruction "Change background to blue"

# Projects
framlit projects list
framlit projects get <id>
framlit projects create "My Video" --code ./video.tsx
framlit projects update <id> --name "New Name"

# Edit a project with typed operations (v0.13+, 0 credits)
framlit projects inspect <id>                     # the document and its revision
framlit node list <projectId>                     # nodes, capabilities, locks; no code
framlit ops apply <projectId> --file ops.json --expected-revision 7 --dry-run
framlit ops apply <projectId> --file ops.json --expected-revision 7
framlit node update <projectId> <nodeId> --x=-10 --width 900
framlit projects validate <id>
framlit projects history <id> --limit 2 --offset 0
framlit projects undo <id> --expected-revision 8
framlit still <projectId> --frames 0,30,60        # 1 to 4 frames; costs a render, watermarked on Free

# Render (single video)
framlit render <projectId>
framlit render status <renderId> --poll          # NDJSON until done

# Narrated ads — script + voiceover + word-synced visuals (Pro, v0.7+)
framlit narration generate "Built for runners who hate stiff shoes"
framlit narration cap                        # current month usage / cap
framlit narration stages <projectId> --format md > narration.md

# Scenes — design the video as JSON, edit it in Framlit (v0.11+, 0 credits)
framlit scene create --file scene.json --name "Launch"
framlit scene get <projectId> > scene.json        # includes edits made in the editor
framlit scene create --file scene.json --project <projectId>

# Brand DNA (v0.7+)
framlit brand get
framlit brand set --json-file brand.json     # Free: name + 3 colors only

# Discovery
framlit templates --category social
framlit credits
framlit schema                                    # all tools
framlit schema framlit_generate_code              # JSON Schema for one tool
```

Run `framlit help` for the full reference.

## Agent-friendly conventions

| Flag | Behavior |
|---|---|
| `--output json\|text` | Force output mode. Auto-JSON when stdout is piped. |
| `--json '<payload>'` or `--json -` (stdin) | Raw JSON-RPC-style input — bypasses bespoke flags, maps 1:1 to tool schema. |
| `--json-file <path>` | Read the same JSON payload from disk. Path-traversal validated. |
| `--fields "id,name"` | Client-side projection. Shrinks the JSON response to just these dot-paths so big list/get responses don't blow up your context. Supports `items[].id` and `[].id` array projection. |
| `--sanitize` | Strip known prompt-injection markers from text inputs (`brief`, `prompt`, `instruction`) before dispatching. Reports stripped lines on stderr. Opt-in. |
| `--image-gen` (`generate` only) | Force AI product image generation. Adds 3 cr (default flux-schnell) or 12 cr (`--image-gen-model gpt-image-2`). Use when prompt mentions a product but no image is attached — prevents hallucinated URLs / CSS-painted placeholders. v0.9.0+. |
| `--dry-run` | Validate + preview a mutating call without executing. Works without an API key, except on `ops apply`, where the server answers what the batch would do and writes nothing. |
| `--poll` | NDJSON status stream until terminal state. On `render status`. |
| `--expected-revision N` | The revision you read (`projects inspect`). If the project is at another revision the write fails with `REVISION_CONFLICT`, exit 5. On `ops apply`, `node update`, `projects undo`, `projects update` and `scene create`. `ops apply` and `node update` read the current revision when it is absent. |
| `--limit N`, `--offset N` | Page `projects history` (limit 1 to 100). |
| `--frames 0,30,60` | The frames `still` renders (1 to 4). |
| `--x`, `--y`, `--width`, `--height`, `--rotation` | The patch `node update` sends. Negative numbers need the `=` form: `--x=-10`. |
| `framlit schema [tool]` | Runtime JSON Schema introspection for agents. |

For agents loading the CLI as a tool, ship these alongside your harness:

- [`SKILL.md`](./SKILL.md) — invariants and happy-path patterns
- [`CONTEXT.md`](./CONTEXT.md) — vocabulary, services, security model
- [`AGENTS.md`](./AGENTS.md) — README-for-AI entry point

The MCP server can be subset to keep tool count small:

```bash
# Only load narration + scene + brand tools (7/25) to save prompt tokens
npx framlit-mcp --services narration,scene,brand
# Only the seven typed-operation tools
npx framlit-mcp --services edit
# or via env:
FRAMLIT_MCP_SERVICES=scene,brand npx framlit-mcp
```

Categories: `generate`, `project`, `scene`, `edit`, `render`, `template`, `credits`, `preview`, `narration`, `brand`.

With `--output json` the CLI prints the data itself on stdout (an object or an array, no wrapper), so `jq -r .id` or `jq -r .revision` reads it directly.

Errors go to stderr as JSON when output is JSON, with `details` when the server sent them:

```json
{ "error": { "code": "REVISION_CONFLICT", "message": "...", "details": { "currentRevision": 8 } } }
```

| Exit | Meaning |
|---|---|
| `0` | Success |
| `1` | General error |
| `2` | Invalid arguments / validation (`VALIDATION_ERROR`, `INVALID_ARGUMENT`), refused before any request |
| `3` | Auth required (`AUTH_REQUIRED`) |
| `4` | API error, including `NOTHING_TO_UNDO`, `UNVERIFIED_CODE`, `UNSUPPORTED_OPERATION`, `INVALID_CODE` and any other server code, a server-side `VALIDATION_ERROR` included |
| `5` | Revision conflict (`REVISION_CONFLICT`): read the project again and retry at `details.currentRevision` |

## Editing loop

Edits go through typed operations at a known revision:

1. Read: `framlit projects inspect <id>` answers the document and its `revision`.
2. Dry run: `framlit ops apply <id> --file ops.json --expected-revision <revision> --dry-run` shows what would change and writes nothing.
3. Apply: the same command without `--dry-run`; the project moves to `revisionAfter`.
4. Conflict: exit 5 (`REVISION_CONFLICT`) means someone changed the project since you read it.
   Read it again, rebuild the operations, and retry at the current revision.

`ops apply` takes an array of operations, or an object with an `operations` array, from `--file`, `--json '<ops>'` or `--json -` (stdin).
The ten operations are `update_node`, `set_frame_range`, `set_text`, `add_keyframe`, `update_keyframe`, `remove_keyframe`, `shift_track`, `retime_track`, `replace_composition` and `set_canvas`.

## MCP server (for IDE integration)

The same package ships an MCP server. Add to your IDE's config:

```jsonc
{
  "mcpServers": {
    "framlit": {
      "command": "npx",
      "args": ["framlit-mcp"],
      "env": { "FRAMLIT_API_KEY": "fml_your_api_key_here" }
    }
  }
}
```

Works with Cursor (`.cursor/mcp.json`), Claude Desktop
(`claude_desktop_config.json`), VS Code, Windsurf. Every CLI command above is
also exposed as an MCP tool - same handlers, same auth, same credits.

The server reads `FRAMLIT_API_KEY` first and then the key `framlit login` saved to `~/.framlit/config`, so the `env` entry is optional on a machine where you logged in.
It validates every call's arguments before any request.
Results carry `structuredContent`: the tool's data when it is an object, or `{ "result": ... }` when it is an array or a scalar.
Errors answer `isError` with text that carries the error code and its details.

> **Back-compat note:** This package was renamed `framlit-mcp` → `framlit` in
> v0.5.0. Existing configs invoking `npx framlit-mcp` keep working — the
> `framlit` package still ships the `framlit-mcp` binary as an alias.

## Tools

All 25 tools below are available as both CLI commands and MCP tools.

| Tool | CLI | Credits |
|------|-----|---------|
| `framlit_generate_code` | `framlit generate` | 1 |
| `framlit_modify_code` | `framlit modify` | 1 |
| `framlit_list_projects` | `framlit projects list` | 0 |
| `framlit_get_project` | `framlit projects get` | 0 |
| `framlit_create_project` | `framlit projects create` | 0 |
| `framlit_update_project` | `framlit projects update` | 0 |
| `framlit_render_video` | `framlit render` | 0 |
| `framlit_get_render_status` | `framlit render status` | 0 |
| `framlit_list_templates` | `framlit templates` | 0 |
| `framlit_get_credits` | `framlit credits` | 0 |
| `framlit_preview_code` | `framlit preview` | 0 |
| `framlit_create_scene` | `framlit scene create` | 0 |
| `framlit_get_scene` | `framlit scene get` | 0 |
| `framlit_generate_narrated_ad` | `framlit narration generate` | 3 (Pro) |
| `framlit_get_narration_cap` | `framlit narration cap` | 0 |
| `framlit_get_narrated_ad_stages` | `framlit narration stages` | 0 |
| `framlit_get_brand` | `framlit brand get` | 0 |
| `framlit_set_brand` | `framlit brand set` | 0 |
| `framlit_get_document` | `framlit projects inspect` | 0 |
| `framlit_list_nodes` | `framlit node list` | 0 |
| `framlit_apply_operations` | `framlit ops apply`, `framlit node update` | 0 |
| `framlit_validate_project` | `framlit projects validate` | 0 |
| `framlit_render_still` | `framlit still` | 0 (costs a render; watermarked on Free) |
| `framlit_get_history` | `framlit projects history` | 0 |
| `framlit_undo_operations` | `framlit projects undo` | 0 |

## Pricing

CLI and MCP use the same credit system as the Framlit web app — see
[framlit.app/docs/pricing](https://framlit.app/docs/pricing) for current limits and
prices. Free plan videos include a watermark; Editor Pro and Studio don't.

## Development

```bash
npm install
npm run dev:cli -- generate "test"        # CLI in watch mode
npm run dev                               # MCP server in watch mode
npm run lint
npm run build
npm test                                  # 196 tests in 9 files, no network
```

CI (`.github/workflows/ci.yml`) runs `npm ci`, lint, build and test on Node 20 for every push and pull request.

## Environment

| Variable | Description |
|---|---|
| `FRAMLIT_API_KEY` | Your API key. Overrides `framlit login` config, in the CLI and the MCP server. |
| `FRAMLIT_MCP_SERVICES` | Comma-separated tool categories the MCP server loads (`--services` wins). |
| `FRAMLIT_API_URL` | Custom API URL (for local development). |

## Links

- [framlit.app](https://framlit.app) · [Developers](https://framlit.app/developers) · [Pricing](https://framlit.app/docs/pricing) · [API Keys](https://framlit.app/profile)

## License

MIT
