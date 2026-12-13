import { describe, it, expect } from 'vitest';
import {
  generateCodeSchema,
  modifyCodeSchema,
  getProjectSchema,
  createProjectSchema,
  updateProjectSchema,
  renderVideoSchema,
  getRenderStatusSchema,
  listTemplatesSchema,
  previewCodeSchema,
  createSceneSchema,
  operationSchema,
  applyOperationsSchema,
  renderStillSchema,
  getHistorySchema,
  undoOperationsSchema,
} from '../src/core/schemas';

describe('Schema validation', () => {
  describe('generateCodeSchema', () => {
    it('accepts valid input', () => {
      const result = generateCodeSchema.safeParse({ prompt: 'A logo animation' });
      expect(result.success).toBe(true);
    });

    it('accepts with optional format', () => {
      const result = generateCodeSchema.safeParse({ prompt: 'test', format: 'portrait' });
      expect(result.success).toBe(true);
    });

    it('rejects missing prompt', () => {
      const result = generateCodeSchema.safeParse({});
      expect(result.success).toBe(false);
    });

    it('rejects invalid format', () => {
      const result = generateCodeSchema.safeParse({ prompt: 'test', format: 'widescreen' });
      expect(result.success).toBe(false);
    });
  });

  describe('modifyCodeSchema', () => {
    it('accepts valid input', () => {
      const result = modifyCodeSchema.safeParse({
        code: 'export const MyVideo = () => <div />',
        instruction: 'Change background to blue',
      });
      expect(result.success).toBe(true);
    });

    it('rejects missing code', () => {
      const result = modifyCodeSchema.safeParse({ instruction: 'Change color' });
      expect(result.success).toBe(false);
    });

    it('rejects missing instruction', () => {
      const result = modifyCodeSchema.safeParse({ code: 'some code' });
      expect(result.success).toBe(false);
    });
  });

  describe('project schemas', () => {
    it('getProjectSchema requires projectId', () => {
      expect(getProjectSchema.safeParse({}).success).toBe(false);
      expect(getProjectSchema.safeParse({ projectId: 'abc' }).success).toBe(true);
    });

    it('createProjectSchema requires name, optional code/format', () => {
      expect(createProjectSchema.safeParse({}).success).toBe(false);
      expect(createProjectSchema.safeParse({ name: 'My Project' }).success).toBe(true);
      expect(createProjectSchema.safeParse({ name: 'My Project', code: 'code', format: 'square' }).success).toBe(true);
    });

    it('updateProjectSchema requires projectId', () => {
      expect(updateProjectSchema.safeParse({}).success).toBe(false);
      expect(updateProjectSchema.safeParse({ projectId: 'abc' }).success).toBe(true);
      expect(updateProjectSchema.safeParse({ projectId: 'abc', name: 'New Name' }).success).toBe(true);
    });
  });

  describe('render schemas', () => {
    it('renderVideoSchema requires projectId', () => {
      expect(renderVideoSchema.safeParse({}).success).toBe(false);
      expect(renderVideoSchema.safeParse({ projectId: 'proj_123' }).success).toBe(true);
    });

    it('getRenderStatusSchema requires renderId', () => {
      expect(getRenderStatusSchema.safeParse({}).success).toBe(false);
      expect(getRenderStatusSchema.safeParse({ renderId: 'render_abc' }).success).toBe(true);
    });
  });

  describe('listTemplatesSchema', () => {
    it('accepts empty input', () => {
      expect(listTemplatesSchema.safeParse({}).success).toBe(true);
    });

    it('accepts optional filters', () => {
      expect(listTemplatesSchema.safeParse({ category: 'social', official: true }).success).toBe(true);
    });
  });

  describe('previewCodeSchema', () => {
    it('requires code', () => {
      expect(previewCodeSchema.safeParse({}).success).toBe(false);
      expect(previewCodeSchema.safeParse({ code: 'export const X = () => null' }).success).toBe(true);
    });
  });

  describe('expectedRevision on project update and scene create', () => {
    it('is optional and must be a non-negative integer', () => {
      expect(updateProjectSchema.safeParse({ projectId: 'abc', code: 'x', expectedRevision: 3 }).success).toBe(true);
      expect(updateProjectSchema.safeParse({ projectId: 'abc', expectedRevision: -1 }).success).toBe(false);
      expect(createSceneSchema.safeParse({ scene: '{}', projectId: 'abc', expectedRevision: 0 }).success).toBe(true);
      expect(createSceneSchema.safeParse({ scene: '{}', expectedRevision: 1.5 }).success).toBe(false);
    });
  });

  describe('operationSchema', () => {
    it('accepts each of the ten kinds', () => {
      const ops = [
        { op: 'update_node', id: 'n1', patch: { x: 10, y: 20 } },
        { op: 'set_frame_range', id: 'n1', frameRange: [0, 30] },
        { op: 'set_text', path: 'beats[0].label', text: 'Hello' },
        { op: 'add_keyframe', trackId: 't1', keyframe: { frame: 5, x: 1, y: 2 } },
        { op: 'update_keyframe', trackId: 't1', index: 0, frame: 6 },
        { op: 'remove_keyframe', trackId: 't1', index: 0 },
        { op: 'shift_track', trackId: 't1', by: -10 },
        { op: 'retime_track', trackId: 't1', factor: 1.5 },
        { op: 'replace_composition', id: 'composition', code: 'export const X = () => null' },
        { op: 'set_canvas', durationInFrames: 271, keepSpanning: ['n1'] },
      ];
      for (const op of ops) {
        expect(operationSchema.safeParse(op).success, op.op).toBe(true);
      }
    });

    it('accepts a null rotation, which removes it', () => {
      expect(operationSchema.safeParse({ op: 'update_node', id: 'n1', patch: { rotation: null } }).success).toBe(true);
    });

    it('accepts a restore track state on track operations', () => {
      const restore = { frameRange: [0, 30], rawPoints: [], points: [{ frame: 0, x: 0, y: 0 }], smoothing: 'smooth', easing: 'easeIn' };
      expect(operationSchema.safeParse({ op: 'shift_track', trackId: 't1', by: 2, restore }).success).toBe(true);
      expect(operationSchema.safeParse({ op: 'shift_track', trackId: 't1', by: 2, restore: { ...restore, smoothing: 'wobbly' } }).success).toBe(false);
    });

    it('rejects unknown keys on the operation and on the patch', () => {
      expect(operationSchema.safeParse({ op: 'set_text', path: 'title', text: 'x', extra: 1 }).success).toBe(false);
      expect(operationSchema.safeParse({ op: 'update_node', id: 'n1', patch: { color: 'red' } }).success).toBe(false);
    });

    it('rejects an unknown op and bad numbers', () => {
      expect(operationSchema.safeParse({ op: 'delete_node', id: 'n1' }).success).toBe(false);
      expect(operationSchema.safeParse({ op: 'set_frame_range', id: 'n1', frameRange: [-1, 30] }).success).toBe(false);
      expect(operationSchema.safeParse({ op: 'shift_track', trackId: 't1', by: 1.5 }).success).toBe(false);
      expect(operationSchema.safeParse({ op: 'set_canvas', fps: 0 }).success).toBe(false);
      expect(operationSchema.safeParse({ op: 'update_node', id: '', patch: {} }).success).toBe(false);
    });
  });

  describe('applyOperationsSchema', () => {
    const op = { op: 'set_canvas', durationInFrames: 271 };

    it('accepts 1 to 100 operations with a revision and an optional dryRun', () => {
      expect(applyOperationsSchema.safeParse({ projectId: 'p', expectedRevision: 65, operations: [op] }).success).toBe(true);
      expect(applyOperationsSchema.safeParse({ projectId: 'p', expectedRevision: 0, operations: Array(100).fill(op), dryRun: true }).success).toBe(true);
    });

    it('rejects 0 and 101 operations', () => {
      expect(applyOperationsSchema.safeParse({ projectId: 'p', expectedRevision: 65, operations: [] }).success).toBe(false);
      expect(applyOperationsSchema.safeParse({ projectId: 'p', expectedRevision: 65, operations: Array(101).fill(op) }).success).toBe(false);
    });

    it('requires a non-negative integer expectedRevision', () => {
      expect(applyOperationsSchema.safeParse({ projectId: 'p', operations: [op] }).success).toBe(false);
      expect(applyOperationsSchema.safeParse({ projectId: 'p', expectedRevision: -1, operations: [op] }).success).toBe(false);
      expect(applyOperationsSchema.safeParse({ projectId: 'p', expectedRevision: 1.5, operations: [op] }).success).toBe(false);
    });
  });

  describe('renderStillSchema', () => {
    it('accepts 1 to 4 non-negative integer frames', () => {
      expect(renderStillSchema.safeParse({ projectId: 'p', frames: [0] }).success).toBe(true);
      expect(renderStillSchema.safeParse({ projectId: 'p', frames: [0, 1, 2, 3] }).success).toBe(true);
    });

    it('rejects no frames, five frames and bad frames', () => {
      expect(renderStillSchema.safeParse({ projectId: 'p', frames: [] }).success).toBe(false);
      expect(renderStillSchema.safeParse({ projectId: 'p', frames: [0, 1, 2, 3, 4] }).success).toBe(false);
      expect(renderStillSchema.safeParse({ projectId: 'p', frames: [-1] }).success).toBe(false);
      expect(renderStillSchema.safeParse({ projectId: 'p', frames: [0.5] }).success).toBe(false);
    });
  });

  describe('getHistorySchema', () => {
    it('takes an optional limit of 1 to 100 and a non-negative offset', () => {
      expect(getHistorySchema.safeParse({ projectId: 'p' }).success).toBe(true);
      expect(getHistorySchema.safeParse({ projectId: 'p', limit: 100, offset: 0 }).success).toBe(true);
      expect(getHistorySchema.safeParse({ projectId: 'p', limit: 0 }).success).toBe(false);
      expect(getHistorySchema.safeParse({ projectId: 'p', limit: 101 }).success).toBe(false);
      expect(getHistorySchema.safeParse({ projectId: 'p', offset: -1 }).success).toBe(false);
    });
  });

  describe('undoOperationsSchema', () => {
    it('takes an optional non-negative expectedRevision', () => {
      expect(undoOperationsSchema.safeParse({ projectId: 'p' }).success).toBe(true);
      expect(undoOperationsSchema.safeParse({ projectId: 'p', expectedRevision: 66 }).success).toBe(true);
      expect(undoOperationsSchema.safeParse({ projectId: 'p', expectedRevision: -1 }).success).toBe(false);
    });
  });
});
