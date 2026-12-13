#!/usr/bin/env node
/**
 * Framlit CLI
 *
 * Human-friendly and agent-friendly CLI for Framlit.
 * Shares core logic with the MCP server.
 *
 * Usage:
 *   framlit generate <prompt> [--format landscape|portrait|square] [--output json|text] [--dry-run]
 *   framlit modify --code <code|file> --instruction <text> [--output json|text] [--dry-run]
 *   framlit projects list [--output json|text]
 *   framlit projects get <id>
 *   framlit projects create <name> --code <code|file> [--format landscape|portrait|square] [--dry-run]
 *   framlit projects update <id> [--name <name>] [--code <code|file>] [--expected-revision <n>] [--dry-run]
 *   framlit projects inspect <id>
 *   framlit projects validate <id>
 *   framlit projects history <id> [--limit <1-100>] [--offset <n>]
 *   framlit projects undo <id> [--expected-revision <n>] [--dry-run]
 *   framlit node list <projectId>
 *   framlit node update <projectId> <nodeId> [--x <n>] [--y <n>] [--width <n>] [--height <n>] [--rotation <deg>] [--expected-revision <n>] [--dry-run]
 *   framlit ops apply <projectId> --file <ops.json> | --json '<ops>' | --json - [--expected-revision <n>] [--dry-run]
 *   framlit still <projectId> --frames 0,30,60 [--dry-run]
 *   framlit scene create --file <scene.json> [--name <name>] [--project <id>] [--expected-revision <n>] [--dry-run]
 *   framlit scene get <projectId>
 *   framlit render <projectId> [--dry-run]
 *   framlit render status <renderId> [--poll] [--output json|text]
 *   framlit templates [--category <cat>] [--official]
 *   framlit preview <code|file>
 *   framlit credits [--output json|text]
 *   framlit schema [tool-name]
 *   framlit mcp
 *   framlit version
 *   framlit help
 *
 * Negative numbers need the `=` form: --x=-10.
 */

import { parseArgs } from 'node:util';
import { readFileSync, existsSync } from 'node:fs';
import { FramlitClient } from '../api/client.js';
import { TOOL_REGISTRY, getToolByName, zodToJsonSchema } from '../core/registry.js';
import * as handlers from '../core/handlers.js';
import { detectOutputMode, formatOutput, formatError, writeNdjsonLine, setOutputDefaults } from './output.js';
import { EXIT, exitCodeForError } from './exit-codes.js';
import { FramlitApiError, describeError } from '../api/errors.js';
import {
  ValidationError,
  parseNonNegativeInt,
  sanitizeUntrustedText,
  validateResourceId,
  validateTextInput,
  validateSafePath,
} from './validation.js';
import { loadConfig } from './config.js';
import { cmdLogin } from './commands/login.js';
import { cmdWhoami } from './commands/whoami.js';
import { cmdLogout } from './commands/logout.js';
import { cmdNarration } from './commands/narration.js';
import { cmdBrand } from './commands/brand.js';
import { cmdScene } from './commands/scene.js';
import { cmdNode } from './commands/node.js';
import { CLI_CLIENT_NAME, cmdOps, expectedRevisionFlag } from './commands/ops.js';
import { cmdStill } from './commands/still.js';
import { VERSION } from '../version.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------


function getApiKey(): string {
  // Precedence: FRAMLIT_API_KEY env var > saved CLI config.
  // Env var wins so CI / agent setups with `-e FRAMLIT_API_KEY=...` keep
  // working identically.
  const envKey = process.env.FRAMLIT_API_KEY;
  if (envKey) return envKey;

  const cfg = loadConfig();
  if (cfg?.api_key) return cfg.api_key;

  console.error(formatError(
    'No API key configured. Run: framlit login\n' +
    '  or: export FRAMLIT_API_KEY=fml_xxx  (create at https://framlit.app/developers)',
    detectOutputMode(),
    'AUTH_REQUIRED',
  ));
  process.exit(EXIT.AUTH_REQUIRED);
}

/**
 * Resolve a value that could be either inline text or a file path.
 */
function resolveCodeValue(value: string): string {
  if (existsSync(value) && !value.includes('\n')) {
    validateSafePath(value, 'file path');
    return readFileSync(value, 'utf-8');
  }
  return value;
}

/** Print a validation or argument error and exit. */
function exitInvalidArg(message: string, outputMode: ReturnType<typeof detectOutputMode>): never {
  console.error(formatError(message, outputMode, 'INVALID_ARGUMENT'));
  process.exit(EXIT.INVALID_ARGS);
}

function printHelp(): void {
  console.log(`Framlit CLI v${VERSION} — AI-powered video generation

USAGE
  framlit <command> [options]

COMMANDS
  login                    Authorize this machine — opens browser
  whoami                   Show the current account + credits
  logout                   Remove the saved API key
  generate <prompt>        Generate Remotion video code from text
  modify                   Modify existing Remotion code
  projects list            List your projects
  projects get <id>        Get project details
  projects create <name>   Create a new project
  projects update <id>     Update a project [--expected-revision N with --code]
  projects inspect <id>    Read the project as a document at its revision
  projects validate <id>   Check the document rules and the stored code
  projects history <id>    Applied batches, newest first [--limit 1-100] [--offset N]
  projects undo <id>       Undo the newest batch [--expected-revision N]
  node list <projectId>    List nodes: id, kind, frame range, capabilities, locks
  node update <projectId> <nodeId>
                           Move, resize or rotate one node
                           [--x N] [--y N] [--width N] [--height N] [--rotation DEG]
  ops apply <projectId>    Apply typed operations: --file <ops.json>, --json '<ops>' or --json -
                           (--dry-run asks the server and writes nothing)
  still <projectId> --frames 0,30,60
                           Render 1 to 4 frames as still images (costs a render,
                           watermarked on the free plan)
  render <projectId>       Start video rendering
  render status <id>       Check render status
  templates                Browse video templates
  preview <code|file>      Create a preview URL
  credits                  Check credit balance
  narration generate "<brief>"   Full narrated-ad pipeline (Pro, 3 cr, ~90-180s)
  narration cap                  Monthly narrated-ad cap status
  narration stages <id>          Inspect script + audio + storyboard + code
  brand get                      Get effective brand DNA
  brand set --json '<payload>'   Upsert your brand profile
  scene create --file <scene.json> [--name] [--project <id>] [--expected-revision N]
                                 Compile a Framlit Scene v1 into an editable project (0 cr)
  scene get <projectId>          Read a project back as a scene, with editor edits
  schema [tool-name]       Show tool schemas (agent discovery)
  mcp                      Start MCP server (for IDE integration)
  version, --version, -v   Show version
  help                     Show this help

GLOBAL OPTIONS
  --output json|text       Output format (auto: JSON when piped)
  --json '{"key":"val"}'   Raw JSON input (bypass arg parsing)
  --dry-run                Preview request without executing
  --expected-revision N    The revision you read (projects inspect); another
                           revision fails with exit 5. node update and ops apply
                           read the current revision when it is absent.

Negative numbers need the = form: --x=-10

EXIT CODES
  0  Success
  1  General error
  2  Invalid arguments / validation error (nothing was sent)
  3  Authentication required (missing API key)
  4  API error (any error the server answered)
  5  Revision conflict (re-read and retry)

EXAMPLES
  framlit generate "Logo animation with rotating 3D text"
  framlit generate "Product demo" --format portrait --output json
  framlit modify --code ./video.tsx --instruction "Change background to blue"
  framlit render abc123 --dry-run
  framlit render status xyz789 --poll
  framlit schema framlit_generate_code
  echo '{"prompt":"test"}' | framlit generate --json -

AUTH
  Run \`framlit login\` once to save your API key to ~/.framlit/config.
  Alternatively, set FRAMLIT_API_KEY (env var overrides the saved config).

ENVIRONMENT
  FRAMLIT_API_KEY          Your Framlit API key (optional if logged in)
  FRAMLIT_API_URL          Custom API URL (optional, for development)

More info: https://framlit.app/developers`);
}

// ---------------------------------------------------------------------------
// Command implementations
// ---------------------------------------------------------------------------

async function cmdGenerate(positionals: string[], options: Record<string, unknown>): Promise<void> {
  const outputMode = detectOutputMode(options.output as string | undefined);
  const jsonInput = options.json as string | undefined;

  let prompt: string;
  let format: 'landscape' | 'portrait' | 'square' | undefined;
  let imageGen: { enabled: boolean; model?: 'flux-schnell' | 'gpt-image-2' } | undefined;

  if (jsonInput) {
    const input = jsonInput === '-'
      ? readFileSync(0, 'utf-8')
      : jsonInput;
    const parsed = JSON.parse(input);
    prompt = parsed.prompt;
    format = parsed.format;
    imageGen = parsed.imageGen;
  } else {
    prompt = positionals.join(' ');
    format = options.format as typeof format;
    if (options['image-gen']) {
      const m = (options['image-gen-model'] as string | undefined) || 'flux-schnell';
      if (m !== 'flux-schnell' && m !== 'gpt-image-2') {
        exitInvalidArg(`--image-gen-model must be flux-schnell or gpt-image-2 (got "${m}")`, outputMode);
      }
      imageGen = { enabled: true, model: m as 'flux-schnell' | 'gpt-image-2' };
    }
  }

  if (!prompt) {
    exitInvalidArg('prompt is required. Usage: framlit generate <prompt>', outputMode);
  }

  if (options.sanitize) {
    const { value, removed } = sanitizeUntrustedText(prompt);
    if (removed.length) {
      process.stderr.write(`[sanitize] stripped ${removed.length} suspicious line(s) from prompt\n`);
    }
    prompt = value;
  }
  validateTextInput(prompt, 'prompt');

  if (options['dry-run']) {
    const payload = { prompt, format: format ?? 'landscape', ...(imageGen ? { imageGen } : {}) };
    console.log(formatOutput(payload, `[dry-run] Would generate code with prompt: "${prompt}"`, outputMode));
    return;
  }

  const client = new FramlitClient(getApiKey());
  const result = await handlers.handleGenerateCode(client, { prompt, format, imageGen });
  console.log(formatOutput(result.data, result.message, outputMode));
}

async function cmdModify(positionals: string[], options: Record<string, unknown>): Promise<void> {
  const outputMode = detectOutputMode(options.output as string | undefined);
  const jsonInput = options.json as string | undefined;

  let code: string;
  let instruction: string;

  if (jsonInput) {
    const input = jsonInput === '-' ? readFileSync(0, 'utf-8') : jsonInput;
    const parsed = JSON.parse(input);
    code = parsed.code;
    instruction = parsed.instruction;
  } else {
    code = resolveCodeValue(options.code as string || '');
    instruction = options.instruction as string || positionals.join(' ');
  }

  if (!code || !instruction) {
    exitInvalidArg('--code and --instruction are required', outputMode);
  }

  if (options.sanitize) {
    const { value, removed } = sanitizeUntrustedText(instruction);
    if (removed.length) {
      process.stderr.write(`[sanitize] stripped ${removed.length} suspicious line(s) from instruction\n`);
    }
    instruction = value;
  }
  validateTextInput(instruction, 'instruction');

  if (options['dry-run']) {
    const payload = { code: code.substring(0, 100) + '...', instruction };
    console.log(formatOutput(payload, `[dry-run] Would modify code with instruction: "${instruction}"`, outputMode));
    return;
  }

  const client = new FramlitClient(getApiKey());
  const result = await handlers.handleModifyCode(client, { code, instruction });
  console.log(formatOutput(result.data, result.message, outputMode));
}

async function cmdProjects(positionals: string[], options: Record<string, unknown>): Promise<void> {
  const outputMode = detectOutputMode(options.output as string | undefined);
  const sub = positionals[0];

  // Created on first use, so input is validated before a key is needed.
  let lazyClient: FramlitClient | undefined;
  const client = (): FramlitClient => (lazyClient ??= new FramlitClient(getApiKey()));

  switch (sub) {
    case 'list':
    case undefined: {
      const result = await handlers.handleListProjects(client());
      console.log(formatOutput(result.data, result.message, outputMode));
      break;
    }

    case 'get': {
      const id = positionals[1];
      if (!id) exitInvalidArg('Project ID required', outputMode);
      validateResourceId(id, 'projectId');
      const result = await handlers.handleGetProject(client(), { projectId: id });
      console.log(formatOutput(result.data, result.message, outputMode));
      break;
    }

    case 'create': {
      const name = positionals[1];
      if (!name) exitInvalidArg('Project name required', outputMode);
      validateTextInput(name, 'project name', 200);

      const code = options.code ? resolveCodeValue(options.code as string) : undefined;
      const format = options.format as 'landscape' | 'portrait' | 'square' | undefined;

      if (options['dry-run']) {
        console.log(formatOutput({ name, format: format ?? 'landscape', hasCode: !!code }, `[dry-run] Would create project: "${name}"`, outputMode));
        return;
      }

      const result = await handlers.handleCreateProject(client(), { name, code, format });
      console.log(formatOutput(result.data, result.message, outputMode));
      break;
    }

    case 'update': {
      const id = positionals[1];
      if (!id) exitInvalidArg('Project ID required', outputMode);
      validateResourceId(id, 'projectId');

      const name = options.name as string | undefined;
      if (name) validateTextInput(name, 'project name', 200);
      const code = options.code ? resolveCodeValue(options.code as string) : undefined;
      const expectedRevision = expectedRevisionFlag(options);

      if (options['dry-run']) {
        console.log(formatOutput({ projectId: id, name, hasCode: !!code, expectedRevision }, `[dry-run] Would update project: ${id}`, outputMode));
        return;
      }

      const result = await handlers.handleUpdateProject(client(), {
        projectId: id,
        name,
        code,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      });
      console.log(formatOutput(result.data, result.message, outputMode));
      break;
    }

    case 'inspect': {
      const id = positionals[1];
      if (!id) exitInvalidArg('Project ID required. Usage: framlit projects inspect <id>', outputMode);
      validateResourceId(id, 'projectId');
      const result = await handlers.handleGetDocument(client(), { projectId: id });
      console.log(formatOutput(result.data, result.message, outputMode));
      break;
    }

    case 'validate': {
      const id = positionals[1];
      if (!id) exitInvalidArg('Project ID required. Usage: framlit projects validate <id>', outputMode);
      validateResourceId(id, 'projectId');
      const result = await handlers.handleValidateProject(client(), { projectId: id });
      console.log(formatOutput(result.data, result.message, outputMode));
      break;
    }

    case 'history': {
      const id = positionals[1];
      if (!id) exitInvalidArg('Project ID required. Usage: framlit projects history <id> [--limit N] [--offset N]', outputMode);
      validateResourceId(id, 'projectId');
      const limit = options.limit !== undefined ? parseNonNegativeInt(options.limit, '--limit') : undefined;
      if (limit !== undefined && (limit < 1 || limit > 100)) {
        throw new ValidationError(`--limit must be between 1 and 100 (got ${limit})`);
      }
      const offset = options.offset !== undefined ? parseNonNegativeInt(options.offset, '--offset') : undefined;
      const result = await handlers.handleGetHistory(client(), {
        projectId: id,
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
      });
      console.log(formatOutput(result.data, result.message, outputMode));
      break;
    }

    case 'undo': {
      const id = positionals[1];
      if (!id) exitInvalidArg('Project ID required. Usage: framlit projects undo <id> [--expected-revision N]', outputMode);
      validateResourceId(id, 'projectId');
      const expectedRevision = expectedRevisionFlag(options);

      if (options['dry-run']) {
        console.log(formatOutput({ projectId: id, expectedRevision }, `[dry-run] Would undo the newest batch of project: ${id}`, outputMode));
        return;
      }

      const result = await handlers.handleUndoOperations(
        client(),
        { projectId: id, ...(expectedRevision !== undefined ? { expectedRevision } : {}) },
        CLI_CLIENT_NAME,
      );
      console.log(formatOutput(result.data, result.message, outputMode));
      break;
    }

    default:
      console.error(formatError(`Unknown projects subcommand: ${sub}`, outputMode, 'UNKNOWN_COMMAND'));
      process.exit(EXIT.INVALID_ARGS);
  }
}

async function cmdRender(positionals: string[], options: Record<string, unknown>): Promise<void> {
  const outputMode = detectOutputMode(options.output as string | undefined);
  const client = new FramlitClient(getApiKey());

  // framlit render status <renderId>
  if (positionals[0] === 'status') {
    const renderId = positionals[1];
    if (!renderId) exitInvalidArg('Render ID required', outputMode);
    validateResourceId(renderId, 'renderId');

    if (options.poll) {
      // Poll mode: stream NDJSON until completion
      let done = false;
      while (!done) {
        const result = await handlers.handleGetRenderStatus(client, { renderId });
        const data = result.data as { status: string };
        writeNdjsonLine(result.data);
        if (data.status === 'completed' || data.status === 'failed') {
          done = true;
        } else {
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    } else {
      const result = await handlers.handleGetRenderStatus(client, { renderId });
      console.log(formatOutput(result.data, result.message, outputMode));
    }
    return;
  }

  // framlit render <projectId>
  const projectId = positionals[0];
  if (!projectId) exitInvalidArg('Project ID required', outputMode);
  validateResourceId(projectId, 'projectId');

  if (options['dry-run']) {
    console.log(formatOutput({ projectId }, `[dry-run] Would start render for project: ${projectId}`, outputMode));
    return;
  }

  const result = await handlers.handleRenderVideo(client, { projectId });
  console.log(formatOutput(result.data, result.message, outputMode));
}

async function cmdTemplates(_positionals: string[], options: Record<string, unknown>): Promise<void> {
  const outputMode = detectOutputMode(options.output as string | undefined);
  const client = new FramlitClient(getApiKey());

  const category = options.category as string | undefined;
  if (category) validateTextInput(category, 'category', 100);
  const official = options.official as boolean | undefined;

  const result = await handlers.handleListTemplates(client, { category, official });
  console.log(formatOutput(result.data, result.message, outputMode));
}

async function cmdPreview(positionals: string[], options: Record<string, unknown>): Promise<void> {
  const outputMode = detectOutputMode(options.output as string | undefined);

  const codeInput = positionals[0];
  if (!codeInput) exitInvalidArg('Code or file path required', outputMode);

  const code = resolveCodeValue(codeInput);
  const client = new FramlitClient(getApiKey());
  const result = await handlers.handlePreviewCode(client, { code });
  console.log(formatOutput(result.data, result.message, outputMode));
}

async function cmdCredits(options: Record<string, unknown>): Promise<void> {
  const outputMode = detectOutputMode(options.output as string | undefined);
  const client = new FramlitClient(getApiKey());
  const result = await handlers.handleGetCredits(client);
  console.log(formatOutput(result.data, result.message, outputMode));
}

function cmdSchema(positionals: string[], options: Record<string, unknown>): void {
  const outputMode = detectOutputMode(options.output as string | undefined);
  const toolName = positionals[0];

  if (toolName) {
    const entry = getToolByName(toolName);
    if (!entry) {
      console.error(formatError(`Unknown tool: ${toolName}. Run "framlit schema" to list all tools.`, outputMode, 'NOT_FOUND'));
      process.exit(EXIT.INVALID_ARGS);
    }

    const schema = {
      name: entry.name,
      description: entry.description,
      credits: entry.credits,
      category: entry.category,
      inputSchema: zodToJsonSchema(entry.schema),
    };
    console.log(JSON.stringify(schema, null, 2));
  } else {
    // List all tools
    const tools = TOOL_REGISTRY.map((t) => ({
      name: t.name,
      description: t.description.split('\n')[0],
      credits: t.credits,
      category: t.category,
    }));

    if (outputMode === 'json') {
      console.log(JSON.stringify(tools, null, 2));
    } else {
      console.log(`Available tools (${tools.length}):\n`);
      for (const t of tools) {
        const creditLabel = t.credits === 0 ? 'free' : `${t.credits} cr`;
        console.log(`  ${t.name.padEnd(30)} ${creditLabel.padEnd(8)} ${t.description}`);
      }
      console.log(`\nRun "framlit schema <tool-name>" for detailed schema.`);
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    options: {
      // Global
      output: { type: 'string', short: 'o' },
      json: { type: 'string', short: 'j' },
      'json-file': { type: 'string' },
      fields: { type: 'string' },
      sanitize: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },

      // generate / projects create
      format: { type: 'string', short: 'f' },

      // modify
      code: { type: 'string', short: 'c' },
      instruction: { type: 'string', short: 'i' },

      // projects update
      name: { type: 'string', short: 'n' },

      // templates
      category: { type: 'string' },
      official: { type: 'boolean' },

      // render status
      poll: { type: 'boolean' },

      // narration
      target: { type: 'string' },
      voice: { type: 'string' },
      lang: { type: 'string' },
      out: { type: 'string' },

      // scene
      file: { type: 'string' },
      project: { type: 'string' },

      // mcp
      services: { type: 'string' },

      // typed operations (projects history / undo / update, scene create, node, ops, still)
      'expected-revision': { type: 'string' },
      limit: { type: 'string' },
      offset: { type: 'string' },
      frames: { type: 'string' },
      x: { type: 'string' },
      y: { type: 'string' },
      width: { type: 'string' },
      height: { type: 'string' },
      rotation: { type: 'string' },

      // generate — AI image gen (#110 part E, v0.9.0)
      'image-gen': { type: 'boolean' },
      'image-gen-model': { type: 'string' },
    },
  });

  const command = positionals[0];
  const rest = positionals.slice(1);

  if (values.version && !command) {
    console.log(VERSION);
    return;
  }

  if (values.help || !command || command === 'help') {
    printHelp();
    return;
  }

  // Bind --fields globally so individual commands' formatOutput calls
  // honor the mask without each having to thread the option.
  if (typeof values.fields === 'string') {
    setOutputDefaults({ fields: values.fields });
  }

  try {
    switch (command) {
      case 'login':
        await cmdLogin();
        break;
      case 'whoami':
        await cmdWhoami(values);
        break;
      case 'logout':
        cmdLogout();
        break;
      case 'generate':
        await cmdGenerate(rest, values);
        break;
      case 'modify':
        await cmdModify(rest, values);
        break;
      case 'projects':
        await cmdProjects(rest, values);
        break;
      case 'render':
        await cmdRender(rest, values);
        break;
      case 'templates':
        await cmdTemplates(rest, values);
        break;
      case 'preview':
        await cmdPreview(rest, values);
        break;
      case 'credits':
        await cmdCredits(values);
        break;
      case 'narration':
        await cmdNarration(rest, values, getApiKey);
        break;
      case 'brand':
        await cmdBrand(rest, values, getApiKey);
        break;
      case 'scene':
        await cmdScene(rest, values, getApiKey);
        break;
      case 'node':
        await cmdNode(rest, values, getApiKey);
        break;
      case 'ops':
        await cmdOps(rest, values, getApiKey);
        break;
      case 'still':
        await cmdStill(rest, values, getApiKey);
        break;
      case 'schema':
        cmdSchema(rest, values);
        break;
      case 'mcp': {
        // Start the MCP server - dynamic import to avoid loading MCP deps for CLI commands
        const { startMcpServer } = await import('../mcp/server.js');
        await startMcpServer();
        break;
      }
      case 'version':
        console.log(VERSION);
        break;
      default:
        console.error(formatError(`Unknown command: ${command}. Run "framlit help" for usage.`, detectOutputMode(values.output as string | undefined), 'UNKNOWN_COMMAND'));
        process.exit(EXIT.INVALID_ARGS);
    }
  } catch (error) {
    const mode = detectOutputMode(values.output as string | undefined);
    if (error instanceof ValidationError) {
      console.error(formatError(error.message, mode, 'VALIDATION_ERROR'));
      process.exit(EXIT.INVALID_ARGS);
    }
    // JSON.parse of user input (--json, a scene); the client never lets one through.
    if (error instanceof SyntaxError) {
      console.error(formatError(`Input is not valid JSON: ${error.message}`, mode, 'INVALID_ARGUMENT'));
      process.exit(EXIT.INVALID_ARGS);
    }
    // Classified by the typed error's status and code, never by message text.
    const { code, message, details } = describeError(error);
    console.error(formatError(message, mode, code, details));
    process.exit(exitCodeForError(code, error instanceof FramlitApiError && error.status > 0));
  }
}

// Run only as the `framlit` binary; tests import main() without running it.
if (require.main === module) {
  main();
}
