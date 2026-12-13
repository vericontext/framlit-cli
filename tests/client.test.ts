import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FramlitClient } from '../src/api/client';
import { FramlitApiError, describeError } from '../src/api/errors';

const BASE = 'https://api.test';
const PROJECT = '00000000-0000-4000-8000-000000000000';

interface Call {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

let calls: Call[];
let answer: () => Response;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function client(): FramlitClient {
  return new FramlitClient('fml_dummy', BASE);
}

function lastCall(): Call {
  const call = calls[calls.length - 1];
  if (!call) throw new Error('no fetch call');
  return call;
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  calls = [];
  answer = () => json({ data: { ok: true } });
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({
      url: String(input),
      method: init.method ?? 'GET',
      body,
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    return answer();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FramlitClient responses', () => {
  it('unwraps data on success and sends the key', async () => {
    answer = () => json({ data: { id: PROJECT, name: 'n', code: 'c', revision: 3 } });
    const project = await client().getProject(PROJECT);
    expect(project).toEqual({ id: PROJECT, name: 'n', code: 'c', revision: 3 });
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}`);
    expect(lastCall().method).toBe('GET');
    expect(lastCall().headers.Authorization).toBe('Bearer fml_dummy');
  });

  it('throws a typed error carrying status, code and details for a 409 REVISION_CONFLICT', async () => {
    answer = () =>
      json(
        {
          error: 'The project is at revision 66. Read it again and send operations for that revision.',
          code: 'REVISION_CONFLICT',
          details: { currentRevision: 66 },
        },
        409
      );
    const error = await caught(
      client().applyOperations(PROJECT, { expectedRevision: 65, operations: [{ op: 'set_canvas', fps: 30 }] })
    );
    expect(error).toBeInstanceOf(FramlitApiError);
    const apiError = error as FramlitApiError;
    expect(apiError.status).toBe(409);
    expect(apiError.code).toBe('REVISION_CONFLICT');
    expect(apiError.details).toEqual({ currentRevision: 66 });
  });

  it('throws a typed error with the status for an HTML failure, not a SyntaxError', async () => {
    answer = () => new Response('<html>Bad gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } });
    const error = await caught(client().getDocument(PROJECT));
    expect(error).toBeInstanceOf(FramlitApiError);
    expect(error).not.toBeInstanceOf(SyntaxError);
    expect((error as FramlitApiError).status).toBe(502);
    expect((error as FramlitApiError).message).toContain('502');
    expect(describeError(error).code).toBe('API_ERROR');
  });

  it('throws a typed error with the status for a successful answer that is not JSON', async () => {
    answer = () => new Response('<html>ok</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    const error = await caught(client().listProjects());
    expect(error).toBeInstanceOf(FramlitApiError);
    expect((error as FramlitApiError).message).toContain('200');
  });

  it('turns a network failure into a typed error classified as API_ERROR', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:9') });
    });
    const error = await caught(client().getDocument(PROJECT));
    expect(error).toBeInstanceOf(FramlitApiError);
    expect((error as FramlitApiError).status).toBe(0);
    expect((error as FramlitApiError).message).toContain('ECONNREFUSED');
    expect(describeError(error).code).toBe('API_ERROR');
  });

  it('keeps the pricing hint for INSUFFICIENT_CREDITS', async () => {
    answer = () => json({ error: 'Insufficient credits', code: 'INSUFFICIENT_CREDITS' }, 402);
    const error = (await caught(client().generateCode({ prompt: 'x' }))) as FramlitApiError;
    expect(error.code).toBe('INSUFFICIENT_CREDITS');
    expect(error.message).toContain('Insufficient credits');
    expect(error.message).toContain('https://framlit.app/docs/pricing');
  });

  it('keeps the pricing hint for PLAN_LIMIT_EXCEEDED', async () => {
    answer = () => json({ error: 'Plan limit reached', code: 'PLAN_LIMIT_EXCEEDED' }, 403);
    const error = (await caught(client().createProject({ name: 'x' }))) as FramlitApiError;
    expect(error.code).toBe('PLAN_LIMIT_EXCEEDED');
    expect(error.message).toContain('https://framlit.app/docs/pricing');
  });

  it('encodes every interpolated path segment', async () => {
    const id = 'a/b c';
    const c = client();
    await c.getProject(id);
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/a%2Fb%20c`);
    await c.updateProject(id, { name: 'x' });
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/a%2Fb%20c`);
    await c.getRenderStatus(id);
    expect(lastCall().url).toBe(`${BASE}/api/mcp/render/a%2Fb%20c`);
    await c.getScene(id);
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/a%2Fb%20c/scene`);
    answer = () => json({ data: { stages: {} } });
    await c.getNarratedAdStages(id);
    expect(lastCall().url).toBe(`${BASE}/api/mcp/narrated-ad/stages/a%2Fb%20c`);
    answer = () => new Response('# md', { status: 200 });
    await c.getNarratedAdStages(id, 'md');
    expect(lastCall().url).toBe(`${BASE}/api/mcp/narrated-ad/stages/a%2Fb%20c?format=md`);
    answer = () => json({ data: {} });
    await c.getDocument(id);
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/a%2Fb%20c/document`);
    await c.applyOperations(id, { expectedRevision: 1, operations: [{ op: 'set_canvas', fps: 30 }] });
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/a%2Fb%20c/operations`);
    await c.validateProject(id);
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/a%2Fb%20c/validate`);
    await c.getHistory(id);
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/a%2Fb%20c/history`);
    await c.undoOperations(id);
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/a%2Fb%20c/undo`);
    await c.renderStill(id, [0]);
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/a%2Fb%20c/still`);
  });
});

describe('FramlitClient typed-operations endpoints', () => {
  it('getDocument: GET /projects/{id}/document', async () => {
    const data = { projectId: PROJECT, revision: 65, document: { revision: 65 }, capabilities: { text: false, layers: false }, schemaFound: true };
    answer = () => json({ data });
    expect(await client().getDocument(PROJECT)).toEqual(data);
    expect(lastCall().method).toBe('GET');
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}/document`);
    expect(lastCall().body).toBeUndefined();
  });

  it('applyOperations: POST /projects/{id}/operations with the batch', async () => {
    const params = {
      expectedRevision: 65,
      operations: [{ op: 'set_canvas' as const, durationInFrames: 271 }],
      dryRun: true,
      client: 'framlit-cli',
    };
    await client().applyOperations(PROJECT, params);
    expect(lastCall().method).toBe('POST');
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}/operations`);
    expect(lastCall().body).toEqual(params);
  });

  it('validateProject: POST /projects/{id}/validate with an empty object body', async () => {
    await client().validateProject(PROJECT);
    expect(lastCall().method).toBe('POST');
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}/validate`);
    expect(lastCall().body).toEqual({});
  });

  it('getHistory: GET /projects/{id}/history with limit and offset in the query', async () => {
    const c = client();
    await c.getHistory(PROJECT, { limit: 2, offset: 4 });
    expect(lastCall().method).toBe('GET');
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}/history?limit=2&offset=4`);
    await c.getHistory(PROJECT, { limit: 5 });
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}/history?limit=5`);
    await c.getHistory(PROJECT, { offset: 0 });
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}/history?offset=0`);
    await c.getHistory(PROJECT);
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}/history`);
  });

  it('undoOperations: POST /projects/{id}/undo with `{}` when no revision is given', async () => {
    const c = client();
    await c.undoOperations(PROJECT);
    expect(lastCall().method).toBe('POST');
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}/undo`);
    expect(lastCall().body).toEqual({});
    await c.undoOperations(PROJECT, { expectedRevision: 66, client: 'framlit-cli' });
    expect(lastCall().body).toEqual({ expectedRevision: 66, client: 'framlit-cli' });
  });

  it('renderStill: POST /projects/{id}/still with frames', async () => {
    const data = { revision: 65, stills: [{ frame: 0, url: 'https://x/0.jpg' }], errors: [] };
    answer = () => json({ data });
    expect(await client().renderStill(PROJECT, [0, 30])).toEqual(data);
    expect(lastCall().method).toBe('POST');
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}/still`);
    expect(lastCall().body).toEqual({ frames: [0, 30] });
  });

  it('updateProject sends expectedRevision', async () => {
    await client().updateProject(PROJECT, { code: 'x', expectedRevision: 7 });
    expect(lastCall().method).toBe('PUT');
    expect(lastCall().url).toBe(`${BASE}/api/mcp/projects/${PROJECT}`);
    expect(lastCall().body).toEqual({ code: 'x', expectedRevision: 7 });
  });

  it('createScene sends expectedRevision', async () => {
    await client().createScene({ scene: { version: 1 }, projectId: PROJECT, expectedRevision: 7 });
    expect(lastCall().method).toBe('POST');
    expect(lastCall().url).toBe(`${BASE}/api/mcp/scenes`);
    expect(lastCall().body).toEqual({ scene: { version: 1 }, projectId: PROJECT, expectedRevision: 7 });
  });
});

describe('FramlitClient non-request paths', () => {
  it('uploadAsset failure is a typed error', async () => {
    answer = () => json({ error: 'Too large', code: 'VALIDATION_ERROR' }, 413);
    const error = await caught(client().uploadAsset(new Uint8Array([1, 2]), 'a.png', 'image/png'));
    expect(error).toBeInstanceOf(FramlitApiError);
    expect((error as FramlitApiError).status).toBe(413);
    expect((error as FramlitApiError).code).toBe('VALIDATION_ERROR');
  });

  it('uploadAsset HTML failure is a typed error with the status', async () => {
    answer = () => new Response('<html></html>', { status: 500 });
    const error = await caught(client().uploadAsset(new Uint8Array([1]), 'a.png', 'image/png'));
    expect(error).toBeInstanceOf(FramlitApiError);
    expect((error as FramlitApiError).message).toContain('500');
  });

  it('uploadAsset success answers data', async () => {
    answer = () => json({ data: { url: 'https://x/a.png', path: 'a.png' } });
    expect(await client().uploadAsset(new Uint8Array([1]), 'a.png', 'image/png')).toEqual({
      url: 'https://x/a.png',
      path: 'a.png',
    });
    expect(lastCall().url).toBe(`${BASE}/api/mcp/assets/upload`);
  });

  it('markdown stages export answers the text', async () => {
    answer = () => new Response('# Stages', { status: 200, headers: { 'Content-Type': 'text/markdown' } });
    expect(await client().getNarratedAdStages(PROJECT, 'md')).toBe('# Stages');
  });

  it('markdown stages export failure is a typed error, JSON or not', async () => {
    answer = () => json({ error: 'Project not found', code: 'NOT_FOUND' }, 404);
    const notFound = await caught(client().getNarratedAdStages(PROJECT, 'md'));
    expect(notFound).toBeInstanceOf(FramlitApiError);
    expect((notFound as FramlitApiError).status).toBe(404);
    expect((notFound as FramlitApiError).code).toBe('NOT_FOUND');

    answer = () => new Response('Bad gateway', { status: 502 });
    const html = await caught(client().getNarratedAdStages(PROJECT, 'md'));
    expect(html).toBeInstanceOf(FramlitApiError);
    expect((html as FramlitApiError).message).toContain('502');
  });
});

describe('describeError', () => {
  it('maps 401 to AUTH_REQUIRED', () => {
    expect(describeError(new FramlitApiError('Invalid or revoked API key', { status: 401 })).code).toBe('AUTH_REQUIRED');
  });

  it('maps the UNAUTHORIZED code to AUTH_REQUIRED', () => {
    const described = describeError(new FramlitApiError('Invalid or revoked API key', { status: 403, code: 'UNAUTHORIZED' }));
    expect(described).toEqual({ code: 'AUTH_REQUIRED', message: 'Invalid or revoked API key' });
  });

  it('maps 404 to NOT_FOUND', () => {
    expect(describeError(new FramlitApiError('Project not found', { status: 404, code: 'NOT_FOUND' })).code).toBe('NOT_FOUND');
    expect(describeError(new FramlitApiError('Not found', { status: 404 })).code).toBe('NOT_FOUND');
  });

  it('maps 429 to RATE_LIMITED', () => {
    const described = describeError(
      new FramlitApiError('Rate limit exceeded', { status: 429, code: 'RATE_LIMIT_EXCEEDED', details: { retryAfter: 30 } })
    );
    expect(described).toEqual({ code: 'RATE_LIMITED', message: 'Rate limit exceeded', details: { retryAfter: 30 } });
  });

  it('passes REVISION_CONFLICT through with the current revision in the message and details', () => {
    const described = describeError(
      new FramlitApiError('The project is at revision 66. Read it again.', {
        status: 409,
        code: 'REVISION_CONFLICT',
        details: { currentRevision: 66 },
      })
    );
    expect(described.code).toBe('REVISION_CONFLICT');
    expect(described.message).toContain('66');
    expect(described.details).toEqual({ currentRevision: 66 });
  });

  it('adds the current revision to a REVISION_CONFLICT message that lacks it', () => {
    const described = describeError(
      new FramlitApiError('Conflict', { status: 409, code: 'REVISION_CONFLICT', details: { currentRevision: 12 } })
    );
    expect(described.message).toContain('12');
  });

  it.each(['NOTHING_TO_UNDO', 'UNVERIFIED_CODE', 'UNSUPPORTED_OPERATION', 'INVALID_CODE', 'INSUFFICIENT_CREDITS', 'SOMETHING_NEW'])(
    'passes the server code %s through unchanged',
    (code) => {
      const described = describeError(new FramlitApiError('msg', { status: 422, code, details: { node: 'n1' } }));
      expect(described).toEqual({ code, message: 'msg', details: { node: 'n1' } });
    }
  );

  it('answers API_ERROR without a server code', () => {
    expect(describeError(new FramlitApiError('boom', { status: 500 }))).toEqual({ code: 'API_ERROR', message: 'boom' });
    expect(describeError(new Error('plain'))).toEqual({ code: 'API_ERROR', message: 'plain' });
    expect(describeError('text').code).toBe('API_ERROR');
  });
});
