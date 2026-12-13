import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DocumentResult, OperationsResult, Project, SceneResult, UndoResult } from '../src/api/client';

// Every test runs main() in-process: a fake fetch records each request, the
// key is a dummy, HOME is a temp directory and process.exit throws.

const BASE = 'https://api.test';
const P = '00000000-0000-4000-8000-000000000000';
const DOC_URL = `${BASE}/api/mcp/projects/${P}/document`;
const OPS_URL = `${BASE}/api/mcp/projects/${P}/operations`;

class ExitSentinel extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

interface Call {
  url: string;
  method: string;
  body: unknown;
}

type Responder = (call: Call) => Response | Promise<Response>;

let tempHome: string;
let calls: Call[];
let respond: Responder;
let exits: Array<number | undefined>;
let logs: string[];
let errors: string[];
let stderrWrites: string[];

const saved = {
  HOME: process.env.HOME,
  FRAMLIT_API_KEY: process.env.FRAMLIT_API_KEY,
  FRAMLIT_API_URL: process.env.FRAMLIT_API_URL,
};

function restoreEnv(name: keyof typeof saved): void {
  const value = saved[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const document: DocumentResult['document'] = {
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
  texts: { title: 'Hello' },
  assets: [],
};

const documentResult: DocumentResult = {
  projectId: P,
  revision: 6,
  document,
  capabilities: { text: true, layers: true },
  schemaFound: true,
};

function operationsResult(dryRun: boolean): OperationsResult {
  return {
    dryRun,
    revisionBefore: 6,
    revisionAfter: 7,
    descriptions: ['Moved composition'],
    report: null,
    checks: null,
    document,
  };
}

const undoResult: UndoResult = {
  undoneRevision: 6,
  revisionBefore: 6,
  revisionAfter: 7,
  descriptions: ['Undid a move'],
  report: null,
  checks: null,
  document,
};

const project: Project = {
  id: P,
  name: 'Test',
  code: 'export const Video = () => null;',
  format: 'landscape',
  duration: 270,
  fps: 30,
  revision: 7,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const sceneResult: SceneResult = {
  projectId: P,
  editorUrl: `https://framlit.app/editor/${P}`,
  layers: 2,
  durationInFrames: 90,
};

/** Answers every endpoint the new commands call, like the server would. */
const defaultResponder: Responder = (call) => {
  const path = new URL(call.url).pathname;
  const ops = (call.body ?? {}) as { dryRun?: boolean };
  if (path.endsWith('/document')) return json({ data: documentResult });
  if (path.endsWith('/operations')) return json({ data: operationsResult(ops.dryRun === true) });
  if (path.endsWith('/validate')) return json({ data: { revision: 6, valid: true, report: null, checks: null } });
  if (path.endsWith('/history')) return json({ data: { revision: 6, entries: [], limit: 2, offset: 1, hasMore: false } });
  if (path.endsWith('/undo')) return json({ data: undoResult });
  if (path.endsWith('/still')) {
    return json({ data: { revision: 6, stills: [{ frame: 0, url: 'https://cdn.test/0.png' }], errors: [] } });
  }
  if (path.endsWith('/scenes')) return json({ data: sceneResult });
  if (path === `/api/mcp/projects/${P}`) return json({ data: project });
  return json({ error: 'Not found', code: 'NOT_FOUND' }, 404);
};

beforeEach(() => {
  tempHome = mkdtempSync(join(tmpdir(), 'framlit-cli-dispatch-'));
  process.env.HOME = tempHome;
  process.env.FRAMLIT_API_KEY = 'fml_dummy';
  process.env.FRAMLIT_API_URL = BASE;
  vi.resetModules();

  calls = [];
  respond = defaultResponder;
  exits = [];
  logs = [];
  errors = [];
  stderrWrites = [];

  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const call: Call = {
      url: String(input),
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    };
    calls.push(call);
    return respond(call);
  });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exits.push(code);
    throw new ExitSentinel(code);
  }) as typeof process.exit);
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
  });
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stderrWrites.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  restoreEnv('HOME');
  restoreEnv('FRAMLIT_API_KEY');
  restoreEnv('FRAMLIT_API_URL');
  rmSync(tempHome, { recursive: true, force: true });
});

interface RunResult {
  /** The first exit code (0 when main returned): a sentinel rethrown by main's catch exits again. */
  exit: number;
  stdout: string;
  /** The first line main printed to stderr with console.error. */
  stderr: string;
}

async function run(...argv: string[]): Promise<RunResult> {
  const { main } = await import('../src/cli/index');
  try {
    await main(argv);
  } catch (error) {
    if (!(error instanceof ExitSentinel)) throw error;
  }
  return { exit: exits[0] ?? 0, stdout: logs.join('\n'), stderr: errors[0] ?? '' };
}

function stdoutJson(result: RunResult): Record<string, unknown> {
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

function stderrError(result: RunResult): { code: string; message: string; details?: Record<string, unknown> } {
  return (JSON.parse(result.stderr) as { error: { code: string; message: string; details?: Record<string, unknown> } }).error;
}

function call(index: number): Call {
  const c = calls[index];
  if (!c) throw new Error(`no fetch call #${index}`);
  return c;
}

describe('cli entry point', () => {
  it('importing the module does not run the CLI', async () => {
    await import('../src/cli/index');
    expect(calls).toHaveLength(0);
    expect(logs).toHaveLength(0);
    expect(exits).toHaveLength(0);
  });
});

describe('projects subcommands', () => {
  it('projects inspect reads the document', async () => {
    const r = await run('projects', 'inspect', P, '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(1);
    expect(call(0)).toMatchObject({ method: 'GET', url: DOC_URL });
    expect(stdoutJson(r)).toMatchObject({ projectId: P, revision: 6 });
  });

  it('projects validate POSTs an empty object', async () => {
    const r = await run('projects', 'validate', P, '--output', 'json');
    expect(r.exit).toBe(0);
    expect(call(0)).toMatchObject({ method: 'POST', url: `${BASE}/api/mcp/projects/${P}/validate`, body: {} });
    expect(stdoutJson(r)).toMatchObject({ valid: true });
  });

  it('projects history sends limit and offset in the query', async () => {
    const r = await run('projects', 'history', P, '--limit', '2', '--offset', '1', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(call(0).method).toBe('GET');
    const url = new URL(call(0).url);
    expect(url.pathname).toBe(`/api/mcp/projects/${P}/history`);
    expect(url.searchParams.get('limit')).toBe('2');
    expect(url.searchParams.get('offset')).toBe('1');
  });

  it('projects undo sends expectedRevision and the client name', async () => {
    const r = await run('projects', 'undo', P, '--expected-revision', '6', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(call(0)).toMatchObject({
      method: 'POST',
      url: `${BASE}/api/mcp/projects/${P}/undo`,
      body: { expectedRevision: 6, client: 'framlit-cli' },
    });
    expect(stdoutJson(r)).toMatchObject({ undoneRevision: 6, revisionAfter: 7 });
  });

  it('projects undo without --expected-revision sends no revision', async () => {
    const r = await run('projects', 'undo', P, '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(1);
    expect(call(0).body).toEqual({ client: 'framlit-cli' });
  });

  it('projects update --expected-revision sends it', async () => {
    const r = await run('projects', 'update', P, '--code', 'export const Video = () => null;', '--expected-revision', '4', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(call(0)).toMatchObject({ method: 'PUT', url: `${BASE}/api/mcp/projects/${P}` });
    expect(call(0).body).toMatchObject({ code: 'export const Video = () => null;', expectedRevision: 4 });
  });

  it('projects update --dry-run shows expectedRevision in the payload', async () => {
    const r = await run('projects', 'update', P, '--name', 'x', '--expected-revision', '4', '--dry-run', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(0);
    expect(stdoutJson(r)).toEqual({ projectId: P, name: 'x', hasCode: false, expectedRevision: 4 });
  });
});

describe('scene create', () => {
  it('--expected-revision is sent with the scene', async () => {
    const r = await run('scene', 'create', '--json', '{"version":1}', '--project', P, '--expected-revision', '2', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(call(0)).toMatchObject({ method: 'POST', url: `${BASE}/api/mcp/scenes` });
    expect(call(0).body).toMatchObject({ scene: { version: 1 }, projectId: P, expectedRevision: 2 });
  });

  it('--dry-run shows expectedRevision in the payload', async () => {
    const r = await run('scene', 'create', '--json', '{"version":1}', '--expected-revision', '2', '--dry-run', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(0);
    expect(stdoutJson(r)).toEqual({ scene: { version: 1 }, expectedRevision: 2 });
  });
});

describe('node', () => {
  it('node list answers summaries without code', async () => {
    const r = await run('node', 'list', P, '--output', 'json');
    expect(r.exit).toBe(0);
    expect(call(0)).toMatchObject({ method: 'GET', url: DOC_URL });
    expect(r.stdout).not.toContain('export const Video');
    expect(stdoutJson(r)).toMatchObject({
      revision: 6,
      nodes: [{ id: 'composition', kind: 'code-composition', frameRange: [0, 270], locked: false }],
    });
  });

  it('node update without --expected-revision reads the revision first and notes it on stderr', async () => {
    const r = await run('node', 'update', P, 'composition', '--x=-10', '--width', '640', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(2);
    expect(call(0)).toMatchObject({ method: 'GET', url: DOC_URL });
    expect(call(1)).toMatchObject({ method: 'POST', url: OPS_URL });
    expect(call(1).body).toEqual({
      expectedRevision: 6,
      operations: [{ op: 'update_node', id: 'composition', patch: { x: -10, width: 640 } }],
      client: 'framlit-cli',
    });
    expect(stderrWrites.join('')).toContain('Using revision 6 (read from the project)');
    // stdout stays one JSON document.
    expect(stdoutJson(r)).toMatchObject({ dryRun: false, revisionAfter: 7 });
  });

  it('node update with --expected-revision does not read the document', async () => {
    const r = await run('node', 'update', P, 'composition', '--rotation', '15', '--expected-revision', '3', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(1);
    expect(call(0)).toMatchObject({ method: 'POST', url: OPS_URL });
    expect(call(0).body).toMatchObject({ expectedRevision: 3, operations: [{ patch: { rotation: 15 } }] });
    expect(stderrWrites.join('')).not.toContain('Using revision');
  });

  it('node update --dry-run prints the request without a key or a request', async () => {
    delete process.env.FRAMLIT_API_KEY;
    const r = await run('node', 'update', P, 'composition', '--y', '20', '--dry-run', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(0);
    expect(stdoutJson(r)).toEqual({
      projectId: P,
      operations: [{ op: 'update_node', id: 'composition', patch: { y: 20 } }],
    });
  });
});

describe('ops apply', () => {
  const opsJson = JSON.stringify([{ op: 'set_canvas', durationInFrames: 271 }]);

  it('without --expected-revision reads the revision first and notes it on stderr', async () => {
    const r = await run('ops', 'apply', P, '--json', opsJson, '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(call(0).url).toBe(DOC_URL);
    expect(call(1).url).toBe(OPS_URL);
    expect(call(1).body).toEqual({
      expectedRevision: 6,
      operations: [{ op: 'set_canvas', durationInFrames: 271 }],
      client: 'framlit-cli',
    });
    expect(stderrWrites.join('')).toContain('Using revision 6 (read from the project)');
    expect(stdoutJson(r)).toMatchObject({ revisionBefore: 6, revisionAfter: 7 });
  });

  it('with --expected-revision sends it without reading the document', async () => {
    const r = await run('ops', 'apply', P, '--json', opsJson, '--expected-revision', '6', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(1);
    expect(call(0)).toMatchObject({ method: 'POST', url: OPS_URL, body: { expectedRevision: 6 } });
  });

  it('--dry-run sends dryRun true to the server', async () => {
    const r = await run('ops', 'apply', P, '--json', opsJson, '--expected-revision', '6', '--dry-run', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(1);
    expect(call(0).body).toMatchObject({ dryRun: true, expectedRevision: 6 });
    expect(stdoutJson(r)).toMatchObject({ dryRun: true });
  });

  it('accepts an object with an operations array, read from --file', async () => {
    const file = join(tempHome, 'ops.json');
    writeFileSync(file, JSON.stringify({ operations: [{ op: 'set_text', path: 'title', text: 'Hi' }] }));
    const r = await run('ops', 'apply', P, '--file', file, '--expected-revision', '6', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(call(0).body).toMatchObject({ operations: [{ op: 'set_text', path: 'title', text: 'Hi' }] });
  });

  it('an operation the schema refuses exits 2 before any request', async () => {
    const r = await run('ops', 'apply', P, '--json', '[{"op":"set_text","path":"title"}]', '--expected-revision', '6', '--output', 'json');
    expect(r.exit).toBe(2);
    expect(calls).toHaveLength(0);
    expect(stderrError(r).code).toBe('VALIDATION_ERROR');
  });
});

describe('still', () => {
  it('sends the frames', async () => {
    const r = await run('still', P, '--frames', '0,30', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(call(0)).toMatchObject({ method: 'POST', url: `${BASE}/api/mcp/projects/${P}/still`, body: { frames: [0, 30] } });
    expect(stdoutJson(r)).toMatchObject({ revision: 6, stills: [{ frame: 0 }] });
  });

  it('--dry-run without a key exits 0 with no request', async () => {
    delete process.env.FRAMLIT_API_KEY;
    const r = await run('still', P, '--frames', '0', '--dry-run', '--output', 'json');
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(0);
    expect(stdoutJson(r)).toEqual({ projectId: P, frames: [0] });
  });
});

describe('bad input exits 2 before any request', () => {
  const cases: Array<[string, string[]]> = [
    ['five frames', ['still', P, '--frames', '0,1,2,3,4']],
    ['a frame that is not a number', ['still', P, '--frames', 'a']],
    ['still without --frames', ['still', P]],
    ['ops apply without input', ['ops', 'apply', P]],
    ['ops apply with invalid JSON', ['ops', 'apply', P, '--json', 'not json']],
    ['ops apply with a missing file', ['ops', 'apply', P, '--file', 'missing.json']],
    ['ops apply with a directory as --file', ['ops', 'apply', P, '--file', '.']],
    ['scene create with a missing file', ['scene', 'create', '--file', 'missing.json']],
    ['history with --limit x', ['projects', 'history', P, '--limit', 'x']],
    ['history with --limit 101', ['projects', 'history', P, '--limit', '101']],
    ['node update without a patch flag', ['node', 'update', P, 'n1']],
    ['node update with a non-number', ['node', 'update', P, 'n1', '--x', 'abc']],
    ['a negative revision on undo', ['projects', 'undo', P, '--expected-revision=-1']],
    ['a negative revision on ops apply', ['ops', 'apply', P, '--json', '[]', '--expected-revision=-1']],
    ['an unsafe project id', ['projects', 'inspect', 'a/b']],
    ['invalid JSON for generate', ['generate', '--json', 'not json']],
  ];

  for (const [name, argv] of cases) {
    it(name, async () => {
      const r = await run(...argv, '--output', 'json');
      expect(r.exit).toBe(2);
      expect(calls).toHaveLength(0);
      expect(['INVALID_ARGUMENT', 'VALIDATION_ERROR']).toContain(stderrError(r).code);
    });
  }
});

describe('error mapping', () => {
  const opsArgs = ['ops', 'apply', P, '--json', '[{"op":"set_canvas","durationInFrames":271}]', '--expected-revision', '6'];

  it('409 REVISION_CONFLICT exits 5 with details.currentRevision in the JSON error', async () => {
    respond = () => json({ error: 'The project changed since you read it', code: 'REVISION_CONFLICT', details: { currentRevision: 7 } }, 409);
    const r = await run(...opsArgs, '--output', 'json');
    expect(r.exit).toBe(5);
    const error = stderrError(r);
    expect(error.code).toBe('REVISION_CONFLICT');
    expect(error.details).toEqual({ currentRevision: 7 });
  });

  it('409 REVISION_CONFLICT names the current revision in text mode', async () => {
    respond = () => json({ error: 'The project changed since you read it', code: 'REVISION_CONFLICT', details: { currentRevision: 7 } }, 409);
    const r = await run(...opsArgs, '--output', 'text');
    expect(r.exit).toBe(5);
    expect(r.stderr).toMatch(/^Error: /);
    expect(r.stderr).toContain('revision 7');
  });

  const passedThrough: Array<[string, number, string[]]> = [
    ['NOTHING_TO_UNDO', 409, ['projects', 'undo', P]],
    ['UNVERIFIED_CODE', 422, opsArgs],
    ['UNSUPPORTED_OPERATION', 422, opsArgs],
    ['INVALID_CODE', 422, opsArgs],
    ['SOMETHING_NEW', 400, opsArgs],
    // A server-side refusal is an API error: exit 2 means refused before any request.
    ['VALIDATION_ERROR', 400, ['still', P, '--frames', '0']],
  ];

  for (const [code, status, argv] of passedThrough) {
    it(`${code} exits 4 under its own code`, async () => {
      respond = () => json({ error: `failed with ${code}`, code, details: { reason: 'test' } }, status);
      const r = await run(...argv, '--output', 'json');
      expect(r.exit).toBe(4);
      const error = stderrError(r);
      expect(error.code).toBe(code);
      expect(error.details).toEqual({ reason: 'test' });
    });
  }

  it('401 exits 3 as AUTH_REQUIRED', async () => {
    respond = () => json({ error: 'Invalid or revoked API key', code: 'UNAUTHORIZED' }, 401);
    const r = await run('projects', 'inspect', P, '--output', 'json');
    expect(r.exit).toBe(3);
    expect(stderrError(r).code).toBe('AUTH_REQUIRED');
  });

  it('a rejected fetch exits 4 as API_ERROR', async () => {
    respond = () => {
      throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:9') });
    };
    const r = await run('projects', 'inspect', P, '--output', 'json');
    expect(r.exit).toBe(4);
    const error = stderrError(r);
    expect(error.code).toBe('API_ERROR');
    expect(error.message).toContain('ECONNREFUSED');
    expect(error.details).toBeUndefined();
  });
});
