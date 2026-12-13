---
name: framlit
description: Rules and patterns for using the framlit CLI / MCP server to generate, design, render, and ship Remotion video ads. Load when the user mentions framlit, Remotion video generation, Framlit scenes, narrated ads, or brand profiles.
---

# framlit Skill

> **Naming**: `framlit` (the npm package) is the CLI + MCP server. The web
> app at https://framlit.app is a separate closed product the CLI talks to
> via `/api/mcp/*`. Same convention as `aws`, `gh`, `vercel`.

framlit is an AI video-ad generator for e-commerce. You'll use it to turn a
prompt or a JSON scene into MP4s rendered on AWS Lambda. Same package
ships both the `framlit` CLI and `framlit-mcp` server — pick whichever
surface your harness wires up.

## Invariants

1. **Dry-run first** on anything that costs credits. `--dry-run` validates
   the payload + previews cost without spending. Works without an API key.
2. **Use `--output json`** when parsing. It's auto-on when stdout is piped,
   but be explicit in scripts.
3. **Use `--json '<payload>'`** instead of bespoke flags whenever the command
   supports it. The shape is the canonical tool schema (see
   `framlit schema <tool_name>`). Stdin (`--json -`) and file
   (`--json-file <path>`) variants exist for every json-capable command.
4. **Stream long ops with `--poll`**. `render status --poll` emits NDJSON
   status frames; terminate when status is `completed` or `failed`.
   Don't poll-and-sleep yourself.
5. **Never guess IDs.** Resolve project / render / template IDs by
   listing first. IDs are validated as `[A-Za-z0-9_-]+` and bad values
   raise `VALIDATION_ERROR` (exit 2).
6. **Confirm with the user before destructive ops.** `scene create --project`
   replaces that project's video. Code generation is irreversible (credits spent).
7. **Respect Pro gating.** `narration *` and `brand set`
   beyond name+colors require Pro. Free-tier calls return `403`.

## Auth

```bash
export FRAMLIT_API_KEY=fml_xxx     # preferred for agents — overrides login
framlit whoami                     # confirms key + plan + credits
```

If the user hasn't created a key, point them to
https://framlit.app/developers.

## Happy paths

### 1. One-off video from a prompt

```bash
# Validate the prompt without spending credits
framlit generate --json '{"prompt":"Product demo with fade-in text","format":"portrait"}' \
  --dry-run --output json

# Generate the code (1 credit)
framlit generate --json '{"prompt":"Product demo with fade-in text","format":"portrait"}' \
  --output json > generated.json

# Save it as a project (send the code unchanged)
jq -j .code generated.json > video.tsx      # -j: no trailing newline, the code stays byte for byte
PROJECT_ID=$(framlit projects create "Product demo" --code ./video.tsx --format portrait --output json | jq -r .id)

# Render to MP4 - stream progress until done
RENDER_ID=$(framlit render "$PROJECT_ID" --output json | jq -r .renderId)
framlit render status "$RENDER_ID" --poll --output json | jq -r 'select(.status=="completed") | .downloadUrl'
```

### 1b. Product ad without a product photo (🪄 AI image, v0.9.0+)

When the user wants a product showcase but has no image attached, opt into
AI image generation so the agent calls `generate_product_image` first
instead of hallucinating an image URL or painting CSS shapes:

```bash
# Default: FLUX-schnell (1 base + 3 image-gen = 4 cr, ~3s wall time)
framlit generate "15-second sneaker showcase ad, dark premium background" \
  --image-gen --output json

# Premium: GPT Image 2 (1 + 12 = 13 cr, ~10-15s, photoreal + reference-image input)
framlit generate "Hero shot of a luxury watch, studio lighting" \
  --image-gen --image-gen-model gpt-image-2 --output json

# Same via --json
framlit generate --json '{"prompt":"...","imageGen":{"enabled":true,"model":"flux-schnell"}}' \
  --output json
```

Default to `flux-schnell` unless the user asks for photorealism or has
already mentioned a reference photo. The generated image is saved to the
user's `workspace-assets` Supabase bucket and lands inside `<Img src=...>`
in the returned code automatically — no extra step.

### 2. Narrated ad (Pro, 3 cr, ~90-180s wall time)

```bash
framlit narration cap                                   # check monthly slot
framlit narration generate --json '{"brief":"Built for runners who hate stiff shoes","targetSeconds":20,"language":"en"}' \
  --dry-run --output json
framlit narration generate --json '{"brief":"Built for runners who hate stiff shoes","targetSeconds":20,"language":"en"}' \
  --output json
framlit narration stages <projectId> --format md > narration.md
```

### 3. Brand DNA upsert

```bash
# Free tier: name + 3 colors + fonts only
cat > brand.json <<'JSON'
{ "brand_name": "Acme Run", "colors": ["#0F172A", "#22C55E", "#FFFFFF"] }
JSON
framlit brand set --json-file brand.json --dry-run --output json
framlit brand set --json-file brand.json --output json
framlit brand get --output json
```

### 4. Design the video yourself (Framlit Scene v1, 0 credits, v0.11.0+)

When you know exactly what the video should look like, write it as a scene
instead of a prompt. Framlit compiles the JSON into an editable project:
the user can drag layers, retime them and record motion in the editor, and
you can read their edits back. Never send Remotion code; Framlit only
renders code it produced.

```bash
cat > scene.json <<'JSON'
{
  "version": 1,
  "canvas": { "width": 1080, "height": 1920, "fps": 30, "durationInFrames": 150 },
  "background": { "gradient": { "from": "#0f172a", "to": "#1e293b", "angle": 160 } },
  "layers": [
    { "id": "headline", "type": "text", "text": "Ship faster", "x": 80, "y": 300, "width": 920, "height": 260,
      "style": { "fontFamily": "Poppins", "fontSize": 120, "fontWeight": 800, "color": "#ffffff", "textAlign": "center" },
      "enter": { "preset": "rise" } },
    { "id": "product", "type": "image", "src": "https://example.com/product.png", "x": 140, "y": 640, "width": 800, "height": 800,
      "frameRange": [20, 149], "style": { "objectFit": "contain" }, "enter": { "preset": "pop", "durationInFrames": 20 } },
    { "id": "cta", "type": "text", "text": "Order now", "x": 240, "y": 1560, "width": 600, "height": 140, "frameRange": [60, 149],
      "style": { "background": "#22c55e", "borderRadius": 70, "fontSize": 56, "textAlign": "center", "color": "#052e16" },
      "enter": { "preset": "slideLeft" } }
  ],
  "motion": [{ "layerId": "headline", "points": [{ "frame": 30, "x": 0, "y": 0 }, { "frame": 60, "x": 0, "y": -80 }] }]
}
JSON
framlit scene create --file scene.json --name "Launch" --output json > made.json   # 0 credits
PROJECT=$(jq -r .projectId made.json)

# After the user edits it in the browser, read their changes back:
framlit scene get "$PROJECT" --output json | jq .scene > scene.json
# ...change scene.json, then replace the project's video:
framlit scene create --file scene.json --project "$PROJECT" --output json
```

- Coordinates are pixels on the canvas; `frameRange` is `[first, last]` frame.
- Layer types: `text`, `image`, `video`, `shape`. Media must be `https://`.
- Presets: `fade`, `rise`, `pop`, `slideLeft`, `slideRight`, `wipe`.
- Full schema: https://framlit.app/schemas/framlit-scene.v1.json
- `scene get` on a project Framlit's AI generated returns `complete: false`:
  its layers come back, but sending it back replaces the AI's design.

### 5. Edit a project with typed operations (0 credits, v0.13.0+)

To change one thing (move a node, fix a text, retime a track), edit the project instead of regenerating it.
The loop is read, dry run, apply, and on a conflict read again.

```bash
# Read: the document and its revision
REV=$(framlit projects inspect "$PROJECT" --output json | jq -r .revision)
framlit node list "$PROJECT" --output json        # ids, kinds, frame ranges, capabilities, locks; no code

cat > ops.json <<'JSON'
[{ "op": "set_text", "path": "title", "text": "Ship faster" },
 { "op": "update_node", "id": "headline", "patch": { "y": 280 } }]
JSON

# Dry run: the server says what would change and writes nothing
framlit ops apply "$PROJECT" --file ops.json --expected-revision "$REV" --dry-run --output json
# Apply: the project moves to revisionAfter
framlit ops apply "$PROJECT" --file ops.json --expected-revision "$REV" --output json

# One node, one update_node (negative numbers need the = form)
framlit node update "$PROJECT" headline --x=-10 --width 900 --output json

framlit projects validate "$PROJECT" --output json        # valid + issues
framlit still "$PROJECT" --frames 0,60 --output json      # look at frames (costs a render)
framlit projects history "$PROJECT" --limit 2 --output json
framlit projects undo "$PROJECT" --output json             # reverts the newest batch
```

- Exit 5 means `REVISION_CONFLICT`: someone changed the project since you read it.
  stderr carries `error.details.currentRevision`.
  Read the project again, rebuild the operations for what you see, and retry at that revision; never resend the old batch blindly.
- Without `--expected-revision`, `ops apply` and `node update` read the current revision first and name it on stderr.
  Pass it when you built the operations from a document you read.
- Ops (`op`): `update_node`, `set_frame_range`, `set_text`, `add_keyframe`, `update_keyframe`, `remove_keyframe`, `shift_track`, `retime_track`, `replace_composition`, `set_canvas`.
  Send only ops a node lists in its capabilities; locked nodes accept none.
- `still` takes 1 to 4 frames, each below the canvas `durationInFrames`.
  It costs no credits, but each still is a render, and the free plan watermarks it.
- MCP: the same tools are `framlit_get_document`, `framlit_list_nodes`, `framlit_apply_operations`, `framlit_validate_project`, `framlit_render_still`, `framlit_get_history`, `framlit_undo_operations` (`--services edit` loads only these).

## Discoverability

```bash
framlit help                       # all commands + flags
framlit schema                     # full tool registry (25 tools, JSON Schema)
framlit schema framlit_generate_code   # one tool's input schema
```

If you don't know what arg a tool takes, `framlit schema <name>` is the
authoritative answer — not `--help`, not training data, not this file.

## Output / error contract

JSON mode (the mode you should always use as an agent) prints the data itself on stdout: an object or an array, with no wrapper.
Read fields directly, for example `jq -r .projectId` or `jq -r .revision`.

Errors go to **stderr** as JSON, with `details` when the server sent them:

```json
{ "error": { "code": "REVISION_CONFLICT", "message": "...", "details": { "currentRevision": 8 } } }
```

Over MCP, a successful call answers text plus `structuredContent` (the data, or `{ "result": ... }` when the data is an array or a scalar).
A failed call answers `isError` with text that carries the code and the details.

Common error codes you should expect to handle:

| Code | Meaning | What to do |
|---|---|---|
| `VALIDATION_ERROR` (exit 2) | Bad input caught before any request: wrong type, traversal, control char, ID format (the same code from the server exits 4) | Re-read schema, fix payload |
| `INVALID_ARGUMENT` (exit 2) | Missing required arg, bad enum | Same |
| `AUTH_REQUIRED` (exit 3) | No key / expired session | Ask user to set `FRAMLIT_API_KEY` or `framlit login` (the MCP server reads both) |
| `INSUFFICIENT_CREDITS` (exit 4) | Out of credits | Don't retry — point user at upgrade |
| `RATE_LIMITED` (exit 4) | Too many requests | Backoff, then retry |
| `API_ERROR` (exit 4) | Server / network issue | Retry once with backoff; surface to user if it persists |
| `REVISION_CONFLICT` (exit 5) | The project changed since you read it; `details.currentRevision` is its revision | Re-read it, rebuild the operations, retry at that revision |
| `NOTHING_TO_UNDO` (exit 4) | The project has no batch to undo | Stop; nothing to revert |
| `UNVERIFIED_CODE` (exit 4) | Framlit stores and renders only code it generated | Send `generate` / `modify` output unchanged, or edit with typed operations |
| `UNSUPPORTED_OPERATION` (exit 4) | The node does not accept that operation | Check the node's capabilities in `node list` |
| `INVALID_CODE` (exit 4) | The change would break a check the stored code passes; nothing was written | Change the operations |

Any other server code is passed through as `error.code` with exit 4.

## Anti-patterns

- ❌ Hardcoding credit costs — they change. Read `framlit schema`.
- ❌ Polling render status without `--poll` (you'll burn cycles).
- ❌ Running `generate` in a retry loop — every attempt costs 1 credit.
- ❌ Building payloads with shell string interpolation that contains user
  input. Pipe through `jq -n` instead, or use `--json-file`.
- ❌ Treating text-mode output as parseable. It isn't.

## When to escalate to the user

- A `generate` / `modify` request returns code that doesn't match the brief.
  Don't loop more than once — surface the brief mismatch.
- Any Pro-gated call (`narration`, full `brand set`) when
  `framlit whoami` shows `plan: hobby`. Don't try, you'll get 403.
