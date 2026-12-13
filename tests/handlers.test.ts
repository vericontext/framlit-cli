import { describe, it, expect, vi } from 'vitest';
import type {
  DocumentResult,
  FramlitClient,
  HistoryResult,
  OperationsResult,
  ProjectDocument,
  StillResult,
  UndoResult,
  ValidateResult,
} from '../src/api/client';
import {
  handleApplyOperations,
  handleCreateScene,
  handleGenerateCode,
  handleGetDocument,
  handleGetHistory,
  handleListNodes,
  handleModifyCode,
  handlePreviewCode,
  handleRenderStill,
  handleUndoOperations,
  handleUpdateProject,
  handleValidateProject,
} from '../src/core/handlers';

const PROJECT = 'de6a1cfd-ceec-48ea-98da-abeb73033d7a';

function documentAt(revision: number): ProjectDocument {
  return {
    schemaVersion: 1,
    revision,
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
        capabilities: ['replace_composition', 'set_canvas', 'set_text'],
        code: 'export const Video = () => null;',
      },
      {
        id: 'headline',
        type: 'text',
        x: 80,
        y: 300,
        width: 920,
        height: 240,
        frameRange: [0, 120],
        locked: true,
        capabilities: ['update_node', 'set_frame_range'],
        canMove: false,
        canResize: true,
        label: 'Headline',
        text: 'Ship faster',
      },
    ],
    tracks: [],
    texts: {},
    assets: [],
  };
}

const documentResult: DocumentResult = {
  projectId: PROJECT,
  revision: 65,
  document: documentAt(65),
  capabilities: { text: false, layers: false },
  schemaFound: true,
};

const operationsResult: OperationsResult = {
  dryRun: true,
  revisionBefore: 65,
  revisionAfter: 66,
  descriptions: ['Set the canvas: durationInFrames 270 -> 271.'],
  report: { issues: [] },
  checks: {},
  document: documentAt(66),
};

const validateResult: ValidateResult = { revision: 65, valid: true, report: { issues: [] }, checks: {} };

const historyResult: HistoryResult = {
  revision: 66,
  entries: [
    {
      id: 'e1',
      revisionBefore: 65,
      revisionAfter: 66,
      actor: { kind: 'agent', apiKeyId: 'k1', client: 'framlit-cli' },
      description: 'Set the canvas: durationInFrames 270 -> 271.',
      operations: [{ op: 'set_canvas' }],
      createdAt: '2026-12-13T03:00:00Z',
    },
  ],
  limit: 2,
  offset: 0,
  hasMore: true,
};

const undoResult: UndoResult = {
  undoneRevision: 66,
  revisionBefore: 66,
  revisionAfter: 67,
  descriptions: ['Set the canvas: durationInFrames 271 -> 270.'],
  report: { issues: [] },
  checks: {},
  document: documentAt(67),
};

const stillResult: StillResult = {
  revision: 65,
  stills: [{ frame: 0, url: 'https://cdn.example/still-0.png' }],
  errors: [],
};

/** A hand-made client: every method the handlers call, recording its arguments. No fetch. */
function fakeClient() {
  const fake = {
    getDocument: vi.fn(async (_projectId: string) => documentResult),
    applyOperations: vi.fn(async (_projectId: string, _params: unknown) => operationsResult),
    validateProject: vi.fn(async (_projectId: string) => validateResult),
    getHistory: vi.fn(async (_projectId: string, _params: unknown) => historyResult),
    undoOperations: vi.fn(async (_projectId: string, _params: unknown) => undoResult),
    renderStill: vi.fn(async (_projectId: string, _frames: number[]) => stillResult),
    createPreview: vi.fn(async (_code: string) => ({ previewId: 'pv1', previewUrl: 'https://framlit.app/p/pv1' }) as {
      previewId: string;
      previewUrl: string;
      expiresAt?: string;
    }),
    generateCode: vi.fn(async (_params: unknown) => ({
      code: 'export const X = () => null;',
      creditsUsed: 1,
      creditsRemaining: 9,
      previewUrl: 'https://framlit.app/p/g1',
    })),
    modifyCode: vi.fn(async (_params: unknown) => ({
      code: 'export const Y = () => null;',
      creditsUsed: 1,
      creditsRemaining: 8,
      previewUrl: 'https://framlit.app/p/m1',
    })),
    updateProject: vi.fn(async (projectId: string, _params: unknown) => ({ id: projectId, name: 'P' })),
    createScene: vi.fn(async (_params: unknown) => ({
      projectId: PROJECT,
      editorUrl: 'https://framlit.app/e',
      layers: 1,
      durationInFrames: 150,
    })),
  };
  return { fake, client: fake as unknown as FramlitClient };
}

const EXPIRY_WORDING = /expire|24 ?h/i;

describe('edit handlers', () => {
  it('handleGetDocument reads the document and states the revision', async () => {
    const { fake, client } = fakeClient();
    const result = await handleGetDocument(client, { projectId: PROJECT });
    expect(fake.getDocument).toHaveBeenCalledWith(PROJECT);
    expect(result.data).toBe(documentResult);
    expect(result.message).toContain('revision 65');
    expect(result.message).not.toContain('export const');
  });

  it('handleListNodes derives node summaries without code, and name only from a label', async () => {
    const { fake, client } = fakeClient();
    const result = await handleListNodes(client, { projectId: PROJECT });
    expect(fake.getDocument).toHaveBeenCalledWith(PROJECT);
    expect(result.data).toEqual({
      revision: 65,
      nodes: [
        {
          id: 'composition',
          kind: 'code-composition',
          frameRange: [0, 270],
          capabilities: ['replace_composition', 'set_canvas', 'set_text'],
          locked: false,
        },
        {
          id: 'headline',
          kind: 'text',
          name: 'Headline',
          frameRange: [0, 120],
          capabilities: ['update_node', 'set_frame_range'],
          locked: true,
          canMove: false,
          canResize: true,
        },
      ],
    });
    const nodes = (result.data as { nodes: Array<Record<string, unknown>> }).nodes;
    expect('name' in nodes[0]).toBe(false);
    for (const node of nodes) {
      expect('code' in node).toBe(false);
    }
    expect(JSON.stringify(result.data)).not.toContain('export const');
    expect(result.message).not.toContain('export const');
  });

  it('handleApplyOperations sends the batch with the client label when given', async () => {
    const { fake, client } = fakeClient();
    const operations = [{ op: 'set_canvas' as const, durationInFrames: 271 }];
    const result = await handleApplyOperations(
      client,
      { projectId: PROJECT, expectedRevision: 65, operations, dryRun: true },
      'framlit-cli'
    );
    expect(fake.applyOperations).toHaveBeenCalledWith(PROJECT, {
      expectedRevision: 65,
      operations,
      dryRun: true,
      client: 'framlit-cli',
    });
    expect(result.data).toBe(operationsResult);
    expect(result.message).toContain('Dry run');
    expect(result.message).toContain('Set the canvas: durationInFrames 270 -> 271.');
  });

  it('handleApplyOperations sends no client label when none is given', async () => {
    const { fake, client } = fakeClient();
    const operations = [{ op: 'set_text' as const, path: 'title', text: 'Hi' }];
    await handleApplyOperations(client, { projectId: PROJECT, expectedRevision: 65, operations });
    expect(fake.applyOperations).toHaveBeenCalledWith(PROJECT, { expectedRevision: 65, operations });
  });

  it('handleValidateProject reports valid and the revision', async () => {
    const { fake, client } = fakeClient();
    const result = await handleValidateProject(client, { projectId: PROJECT });
    expect(fake.validateProject).toHaveBeenCalledWith(PROJECT);
    expect(result.data).toBe(validateResult);
    expect(result.message).toBe('Revision 65: valid.');
  });

  it('handleRenderStill asks for the frames and lists the URLs', async () => {
    const { fake, client } = fakeClient();
    const result = await handleRenderStill(client, { projectId: PROJECT, frames: [0] });
    expect(fake.renderStill).toHaveBeenCalledWith(PROJECT, [0]);
    expect(result.data).toBe(stillResult);
    expect(result.message).toContain('https://cdn.example/still-0.png');
    expect(result.isError).toBeUndefined();
  });

  it('handleGetHistory passes limit and offset and lists entry lines', async () => {
    const { fake, client } = fakeClient();
    const result = await handleGetHistory(client, { projectId: PROJECT, limit: 2, offset: 0 });
    expect(fake.getHistory).toHaveBeenCalledWith(PROJECT, { limit: 2, offset: 0 });
    expect(result.data).toBe(historyResult);
    expect(result.message).toContain('65 -> 66');
    expect(result.message).toContain('framlit-cli');
  });

  it('handleUndoOperations forwards expectedRevision and the client label', async () => {
    const { fake, client } = fakeClient();
    const result = await handleUndoOperations(client, { projectId: PROJECT, expectedRevision: 66 }, 'framlit-mcp');
    expect(fake.undoOperations).toHaveBeenCalledWith(PROJECT, { expectedRevision: 66, client: 'framlit-mcp' });
    expect(result.data).toBe(undoResult);
    expect(result.message).toContain('66 -> 67');
  });

  it('handleUndoOperations sends an empty body without expectedRevision or label', async () => {
    const { fake, client } = fakeClient();
    await handleUndoOperations(client, { projectId: PROJECT });
    expect(fake.undoOperations).toHaveBeenCalledWith(PROJECT, {});
  });
});

describe('expectedRevision on existing handlers', () => {
  it('handleUpdateProject forwards expectedRevision', async () => {
    const { fake, client } = fakeClient();
    await handleUpdateProject(client, { projectId: PROJECT, code: 'x', expectedRevision: 65 });
    expect(fake.updateProject).toHaveBeenCalledWith(PROJECT, { code: 'x', expectedRevision: 65 });
  });

  it('handleCreateScene forwards expectedRevision only when given', async () => {
    const { fake, client } = fakeClient();
    await handleCreateScene(client, { scene: '{"version":1}', projectId: PROJECT, expectedRevision: 65 });
    expect(fake.createScene).toHaveBeenLastCalledWith({
      scene: { version: 1 },
      name: undefined,
      projectId: PROJECT,
      expectedRevision: 65,
    });
    await handleCreateScene(client, { scene: '{"version":1}' });
    expect(fake.createScene.mock.calls[1][0]).not.toHaveProperty('expectedRevision');
  });
});

describe('preview expiry', () => {
  it('handlePreviewCode states expiresAt when the answer has it', async () => {
    const { fake, client } = fakeClient();
    fake.createPreview.mockResolvedValueOnce({
      previewId: 'pv1',
      previewUrl: 'https://framlit.app/p/pv1',
      expiresAt: '2026-12-14T03:00:00Z',
    });
    const result = await handlePreviewCode(client, { code: 'x' });
    expect(fake.createPreview).toHaveBeenCalledWith('x');
    expect(result.message).toContain('Expires at 2026-12-14T03:00:00Z');
  });

  it('handlePreviewCode says nothing about expiry when the answer has no expiresAt', async () => {
    const { client } = fakeClient();
    const result = await handlePreviewCode(client, { code: 'x' });
    expect(result.message).toContain('https://framlit.app/p/pv1');
    expect(result.message).not.toMatch(EXPIRY_WORDING);
  });

  it('generate and modify messages carry no hard-coded expiry', async () => {
    const { client } = fakeClient();
    const generated = await handleGenerateCode(client, { prompt: 'logo' });
    expect(generated.message).toContain('https://framlit.app/p/g1');
    expect(generated.message).not.toMatch(EXPIRY_WORDING);

    const modified = await handleModifyCode(client, { code: 'x', instruction: 'blue' });
    expect(modified.message).toContain('https://framlit.app/p/m1');
    expect(modified.message).not.toMatch(EXPIRY_WORDING);
  });
});
