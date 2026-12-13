import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { DocumentResult, FramlitClient, Project } from '../src/api/client';

// Keep every test away from the real ~/.framlit/config and any real key.
let tempHome: string;
const origHome = process.env.HOME;
const origKey = process.env.FRAMLIT_API_KEY;

beforeEach(() => {
  tempHome = mkdtempSync(join(tmpdir(), 'framlit-cli-mcp-'));
  process.env.HOME = tempHome;
  delete process.env.FRAMLIT_API_KEY;
  vi.resetModules();
});

afterEach(() => {
  process.env.HOME = origHome;
  if (origKey === undefined) delete process.env.FRAMLIT_API_KEY;
  else process.env.FRAMLIT_API_KEY = origKey;
  rmSync(tempHome, { recursive: true, force: true });
});

const PROJECT = 'de6a1cfd-ceec-48ea-98da-abeb73033d7a';

const EDIT_TOOLS = [
  'framlit_apply_operations',
  'framlit_get_document',
  'framlit_get_history',
  'framlit_list_nodes',
  'framlit_render_still',
  'framlit_undo_operations',
  'framlit_validate_project',
];

const documentResult: DocumentResult = {
  projectId: PROJECT,
  revision: 6,
  document: {
    schemaVersion: 1,
    revision: 6,
    canvas: { width: 1920, height: 1080, fps: 30, durationInFrames: 270 },
    nodes: [
      {
        id: 'composition',
        type: 'code-composition',
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        frameRange: [0, 270],
        locked: false,
        capabilities: ['replace_composition', 'set_canvas'],
        code: 'export const Video = () => null;',
      },
    ],
    tracks: [],
    texts: {},
    assets: [],
  },
  capabilities: { text: false, layers: false },
  schemaFound: true,
};

const projects: Project[] = [
  {
    id: PROJECT,
    name: 'Demo',
    code: 'export const Video = () => null;',
    format: 'landscape',
    duration: 270,
    fps: 30,
    revision: 6,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

function fakeClient() {
  return {
    getDocument: vi.fn(async () => documentResult),
    listProjects: vi.fn(async () => projects),
    applyOperations: vi.fn(),
    renderStill: vi.fn(),
  };
}

type Fake = ReturnType<typeof fakeClient>;

async function connect(fake: Fake, services: ReadonlySet<string> | null = null): Promise<Client> {
  const { createMcpServer } = await import('../src/mcp/server');
  const server = createMcpServer({
    client: fake as unknown as FramlitClient,
    services: services as Parameters<typeof createMcpServer>[0]['services'],
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientTransport);
  return client;
}

function textOf(result: { content: unknown }): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content.map((c) => c.text ?? '').join('\n');
}

describe('mcp server: ListTools', () => {
  it('lists all 25 tools without a filter, each with an object input schema', async () => {
    const client = await connect(fakeClient());
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(25);
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
    }
    await client.close();
  });

  it('lists exactly the seven edit tools under the edit filter', async () => {
    const client = await connect(fakeClient(), new Set(['edit']));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(EDIT_TOOLS);
    await client.close();
  });

  it('hides filtered-out tools from CallTool', async () => {
    const fake = fakeClient();
    const client = await connect(fake, new Set(['edit']));
    const result = await client.callTool({ name: 'framlit_list_projects', arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Unknown tool');
    expect(fake.listProjects).not.toHaveBeenCalled();
    await client.close();
  });
});

describe('mcp server: argument validation', () => {
  it('rejects framlit_render_still with five frames without calling the client', async () => {
    const fake = fakeClient();
    const client = await connect(fake);
    const result = await client.callTool({
      name: 'framlit_render_still',
      arguments: { projectId: PROJECT, frames: [0, 1, 2, 3, 4] },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('frames');
    expect(fake.renderStill).not.toHaveBeenCalled();
    await client.close();
  });

  it('rejects framlit_apply_operations without expectedRevision without calling the client', async () => {
    const fake = fakeClient();
    const client = await connect(fake);
    const result = await client.callTool({
      name: 'framlit_apply_operations',
      arguments: {
        projectId: PROJECT,
        operations: [{ op: 'set_canvas', durationInFrames: 271 }],
      },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('expectedRevision');
    expect(fake.applyOperations).not.toHaveBeenCalled();
    await client.close();
  });
});

describe('mcp server: results', () => {
  it('answers text plus the handler data as structuredContent for object data', async () => {
    const fake = fakeClient();
    const client = await connect(fake);
    const result = await client.callTool({ name: 'framlit_get_document', arguments: { projectId: PROJECT } });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain('revision 6');
    expect(result.structuredContent).toEqual(documentResult);
    expect(fake.getDocument).toHaveBeenCalledWith(PROJECT);
    await client.close();
  });

  it('wraps array data as { result }', async () => {
    const client = await connect(fakeClient());
    const result = await client.callTool({ name: 'framlit_list_projects', arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ result: projects });
    await client.close();
  });

  it('answers a typed API error as isError text with the code and the details', async () => {
    const { FramlitApiError } = await import('../src/api/errors');
    const fake = fakeClient();
    fake.getDocument.mockRejectedValueOnce(
      new FramlitApiError('Revision conflict', {
        status: 409,
        code: 'REVISION_CONFLICT',
        details: { currentRevision: 7 },
      }),
    );
    const client = await connect(fake);
    const result = await client.callTool({ name: 'framlit_get_document', arguments: { projectId: PROJECT } });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain('REVISION_CONFLICT');
    expect(text).toContain('7');
    expect(text).toContain('"currentRevision": 7');
    expect(result.structuredContent).toBeUndefined();
    await client.close();
  });
});

describe('mcp server: helpers', () => {
  it('toStructuredContent keeps objects, wraps arrays and scalars, omits null', async () => {
    const { toStructuredContent } = await import('../src/mcp/server');
    expect(toStructuredContent({ a: 1 })).toEqual({ a: 1 });
    expect(toStructuredContent([1, 2])).toEqual({ result: [1, 2] });
    expect(toStructuredContent('ok')).toEqual({ result: 'ok' });
    expect(toStructuredContent(null)).toBeUndefined();
    expect(toStructuredContent(undefined)).toBeUndefined();
  });

  it('parseServicesFilter accepts edit from the flag, then the env', async () => {
    const { parseServicesFilter } = await import('../src/mcp/server');
    expect(parseServicesFilter(['node', 'server.js', '--services', 'edit'], {})).toEqual(new Set(['edit']));
    expect(parseServicesFilter(['node', 'server.js', '--services=edit,scene'], {})).toEqual(new Set(['edit', 'scene']));
    expect(parseServicesFilter(['node', 'server.js'], { FRAMLIT_MCP_SERVICES: 'edit' })).toEqual(new Set(['edit']));
    expect(parseServicesFilter(['node', 'server.js'], {})).toBeNull();
  });
});

describe('mcp server: resolveApiKey', () => {
  function writeConfig(apiKey: string): void {
    const dir = join(tempHome, '.framlit');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'config'),
      JSON.stringify({ api_key: apiKey, key_prefix: apiKey.slice(0, 8), created_at: '2026-12-01T00:00:00.000Z' }),
    );
  }

  it('prefers FRAMLIT_API_KEY over the config file', async () => {
    writeConfig('fml_dummy_config');
    const { resolveApiKey } = await import('../src/mcp/server');
    expect(resolveApiKey({ FRAMLIT_API_KEY: 'fml_dummy_env' })).toBe('fml_dummy_env');
  });

  it('falls back to ~/.framlit/config', async () => {
    writeConfig('fml_dummy_config');
    const { resolveApiKey } = await import('../src/mcp/server');
    expect(resolveApiKey({})).toBe('fml_dummy_config');
    expect(resolveApiKey()).toBe('fml_dummy_config');
  });

  it('answers null with neither', async () => {
    const { resolveApiKey } = await import('../src/mcp/server');
    expect(resolveApiKey({})).toBeNull();
    expect(resolveApiKey()).toBeNull();
  });
});
