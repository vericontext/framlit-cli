#!/usr/bin/env node
/**
 * Framlit MCP Server
 *
 * MCP server for AI-powered video generation via Framlit.
 * Enables IDE integration for creating Remotion videos.
 *
 * Importing this module has no side effects: `framlit-mcp` (this file run
 * directly), `framlit mcp` and the package entry point call
 * startMcpServer(), and tests build a server with createMcpServer().
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { z } from 'zod';

import { FramlitClient } from '../api/client.js';
import { describeError } from '../api/errors.js';
import { loadConfig } from '../cli/config.js';
import { VERSION } from '../version.js';
import { TOOL_REGISTRY, getToolByName, zodToJsonSchema, type ToolEntry } from '../core/registry.js';

// Server configuration
const SERVER_NAME = 'framlit-mcp';
const SERVER_VERSION = VERSION;

export type ServicesFilter = ReadonlySet<ToolEntry['category']>;

// ---------------------------------------------------------------------------
// Service filter - agents can subset the tool registry to keep their context
// window small. CLI:  framlit mcp --services narration,scene,brand
//                     npx framlit-mcp --services scene,brand
// Env:                FRAMLIT_MCP_SERVICES=scene,brand
// CLI flag wins over env. Empty / absent -> load everything.
// ---------------------------------------------------------------------------
const ALL_CATEGORIES: ReadonlyArray<ToolEntry['category']> = [
  ...new Set(TOOL_REGISTRY.map((t) => t.category)),
];

export function parseServicesFilter(
  argv: ReadonlyArray<string> = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): ServicesFilter | null {
  let raw: string | undefined;
  // --services foo,bar  OR  --services=foo,bar
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--services' && i + 1 < argv.length) {
      raw = argv[i + 1];
      break;
    }
    if (a.startsWith('--services=')) {
      raw = a.slice('--services='.length);
      break;
    }
  }
  if (!raw) raw = env.FRAMLIT_MCP_SERVICES;
  if (!raw) return null;

  const requested = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const valid = new Set<ToolEntry['category']>();
  const invalid: string[] = [];
  for (const r of requested) {
    if ((ALL_CATEGORIES as ReadonlyArray<string>).includes(r)) {
      valid.add(r as ToolEntry['category']);
    } else {
      invalid.push(r);
    }
  }
  if (invalid.length) {
    console.error(
      `Warning: --services ignored unknown categories: ${invalid.join(', ')}. ` +
      `Valid: ${ALL_CATEGORIES.join(', ')}`,
    );
  }
  return valid.size ? valid : null;
}

/**
 * The API key: FRAMLIT_API_KEY first, then the key `framlit login` saved
 * to ~/.framlit/config (the CLI's own loader). Null when neither exists.
 */
export function resolveApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const fromEnv = env.FRAMLIT_API_KEY;
  if (fromEnv) return fromEnv;
  return loadConfig()?.api_key ?? null;
}

/**
 * A handler's data as MCP structuredContent, which must be an object.
 * Object data is passed as is; an array or a scalar is wrapped as
 * `{ result: data }`; null or undefined data gives no structuredContent.
 */
export function toStructuredContent(data: unknown): Record<string, unknown> | undefined {
  if (data === null || data === undefined) return undefined;
  if (typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>;
  return { result: data };
}

function formatIssues(name: string, error: z.ZodError): string {
  const lines = error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map((p) => String(p)).join('.') : '(arguments)';
    return `- ${path}: ${issue.message}`;
  });
  return `Invalid arguments for ${name}:\n${lines.join('\n')}`;
}

function errorText(err: unknown): string {
  const { code, message, details } = describeError(err);
  const head = `Error [${code}]: ${message}`;
  return details !== undefined ? `${head}\n${JSON.stringify(details, null, 2)}` : head;
}

export interface CreateMcpServerOptions {
  client: FramlitClient;
  /** Categories to expose; null exposes every tool. */
  services: ServicesFilter | null;
}

function activeTools(services: ServicesFilter | null): ReadonlyArray<ToolEntry> {
  return services ? TOOL_REGISTRY.filter((t) => services.has(t.category)) : TOOL_REGISTRY;
}

/** Build the MCP server with its tool and resource handlers, not yet connected. */
export function createMcpServer({ client, services }: CreateMcpServerOptions): Server {
  const tools = activeTools(services);

  const server = new Server(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    }
  );

  // List available tools - built from the (possibly filtered) registry
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: tools.map((entry) => ({
        name: entry.name,
        description: entry.description,
        inputSchema: zodToJsonSchema(entry.schema) as { type: 'object'; [key: string]: unknown },
      })),
    };
  });

  // Handle tool calls - validated with the tool's schema, dispatched via registry
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;

    const entry = getToolByName(name);
    // Hide filtered-out tools the same way unknown ones are hidden - agents
    // shouldn't be able to call something they couldn't list.
    if (!entry || (services && !services.has(entry.category))) {
      return {
        content: [{ type: 'text', text: `Unknown tool: ${name}` }],
        isError: true,
      };
    }

    const parsed = entry.schema.safeParse(args);
    if (!parsed.success) {
      return {
        content: [{ type: 'text', text: formatIssues(name, parsed.error) }],
        isError: true,
      };
    }

    try {
      const result = await entry.handler(client, parsed.data);
      const structuredContent = toStructuredContent(result.data);
      return {
        content: [{ type: 'text', text: result.message }],
        ...(structuredContent ? { structuredContent } : {}),
        ...(result.isError ? { isError: true } : {}),
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: errorText(error) }],
        isError: true,
      };
    }
  });

  // List available resources
  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    return {
      resources: [
        {
          uri: 'framlit://user/credits',
          name: 'Credits Balance',
          description: 'Current credit balance and usage',
          mimeType: 'application/json',
        },
        {
          uri: 'framlit://user/plan',
          name: 'Current Plan',
          description: 'Subscription plan details',
          mimeType: 'application/json',
        },
      ],
    };
  });

  // Read resources
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const { uri } = request.params;

    try {
      if (uri === 'framlit://user/credits' || uri === 'framlit://user/plan') {
        const userInfo = await client.getUserInfo();

        if (uri === 'framlit://user/credits') {
          return {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify({
                  total: userInfo.creditsTotal,
                  used: userInfo.creditsUsed,
                  remaining: userInfo.creditsRemaining,
                }, null, 2),
              },
            ],
          };
        } else {
          return {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify({
                  plan: userInfo.planTier,
                  limits: userInfo.limits,
                }, null, 2),
              },
            ],
          };
        }
      }

      throw new Error(`Unknown resource: ${uri}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to read resource: ${message}`);
    }
  });

  return server;
}

/**
 * Start the server on stdio. Only JSON-RPC goes to stdout; diagnostics go
 * to stderr. Exits 1 when no API key is available.
 */
export async function startMcpServer(): Promise<void> {
  const services = parseServicesFilter(process.argv, process.env);

  const apiKey = resolveApiKey();
  if (!apiKey) {
    console.error('Error: no Framlit API key. Set FRAMLIT_API_KEY or run `framlit login` to save one to ~/.framlit/config.');
    console.error('Get your API key at https://framlit.app/profile');
    process.exit(1);
  }

  const client = new FramlitClient(apiKey);
  const server = createMcpServer({ client, services });
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const toolCount = activeTools(services).length;
  const filterNote = services
    ? ` (services: ${[...services].join(',')} -> ${toolCount}/${TOOL_REGISTRY.length} tools)`
    : ` (${toolCount} tools)`;
  console.error(`${SERVER_NAME} v${SERVER_VERSION} started${filterNote}`);
}

// Run directly (`framlit-mcp`, `node dist/mcp/server.js`). The build is
// CommonJS; under vitest this is false, so tests import without starting.
if (require.main === module) {
  startMcpServer().catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
