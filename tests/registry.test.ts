import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { TOOL_REGISTRY, getToolByName, getToolNames, zodToJsonSchema } from '../src/core/registry';

describe('Tool Registry', () => {
  it('should have all tools registered (v0.12 retired batch, variations and campaign; v0.13 added edit)', () => {
    expect(TOOL_REGISTRY).toHaveLength(25);
  });

  it('should have unique tool names', () => {
    const names = TOOL_REGISTRY.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('all tool names should start with framlit_', () => {
    for (const tool of TOOL_REGISTRY) {
      expect(tool.name).toMatch(/^framlit_/);
    }
  });

  it('all tools should have description, schema, handler, credits, and category', () => {
    for (const tool of TOOL_REGISTRY) {
      expect(tool.description).toBeTruthy();
      expect(tool.schema).toBeDefined();
      expect(typeof tool.handler).toBe('function');
      expect(tool.credits).toBeDefined();
      expect(tool.category).toBeTruthy();
    }
  });

  it('getToolByName returns correct tool', () => {
    const tool = getToolByName('framlit_generate_code');
    expect(tool).toBeDefined();
    expect(tool!.name).toBe('framlit_generate_code');
    expect(tool!.credits).toBe(1);
  });

  it('getToolByName returns undefined for unknown tool', () => {
    expect(getToolByName('nonexistent')).toBeUndefined();
  });

  it('getToolNames returns all names', () => {
    const names = getToolNames();
    expect(names).toHaveLength(25);
    expect(names).toContain('framlit_generate_code');
    expect(names).toContain('framlit_create_scene');
    expect(names).toContain('framlit_get_scene');
    expect(names).toContain('framlit_render_video');
    // v0.7 additions
    expect(names).toContain('framlit_generate_narrated_ad');
    expect(names).toContain('framlit_get_brand');
  });

  it('credit costs: code gen tools cost 1, most others cost 0', () => {
    const codeGenTools = TOOL_REGISTRY.filter((t) =>
      t.name === 'framlit_generate_code' || t.name === 'framlit_modify_code'
    );
    for (const tool of codeGenTools) {
      expect(tool.credits).toBe(1);
    }

    expect(getToolByName('framlit_generate_narrated_ad')!.credits).toBe(3);
  });

  it('does not register the retired batch, variations and campaign tools', () => {
    const names = getToolNames();
    for (const name of names) {
      expect(name).not.toMatch(/batch|variation|campaign/);
    }
  });
});

describe('zodToJsonSchema', () => {
  it('converts generateCodeSchema correctly', () => {
    const tool = getToolByName('framlit_generate_code')!;
    const jsonSchema = zodToJsonSchema(tool.schema);

    expect(jsonSchema.type).toBe('object');
    expect(jsonSchema.properties).toBeDefined();

    const props = jsonSchema.properties as Record<string, Record<string, unknown>>;
    expect(props.prompt).toBeDefined();
    expect(props.prompt.type).toBe('string');
    expect(props.format).toBeDefined();

    const required = jsonSchema.required as string[];
    expect(required).toContain('prompt');
    expect(required).not.toContain('format');
  });

  it('converts empty schema (listProjects) correctly', () => {
    const tool = getToolByName('framlit_list_projects')!;
    const jsonSchema = zodToJsonSchema(tool.schema);

    expect(jsonSchema.type).toBe('object');
    const props = jsonSchema.properties as Record<string, unknown>;
    expect(Object.keys(props)).toHaveLength(0);
  });
});

describe('edit tools', () => {
  const EDIT_TOOLS = [
    'framlit_get_document',
    'framlit_list_nodes',
    'framlit_apply_operations',
    'framlit_validate_project',
    'framlit_render_still',
    'framlit_get_history',
    'framlit_undo_operations',
  ];

  it('registers exactly the seven edit tools under category edit, all free', () => {
    const edit = TOOL_REGISTRY.filter((t) => t.category === 'edit');
    expect(edit.map((t) => t.name).sort()).toEqual([...EDIT_TOOLS].sort());
    for (const tool of edit) {
      expect(tool.credits).toBe(0);
    }
  });

  it('framlit_apply_operations requires projectId, expectedRevision and operations and lists the ten ops', () => {
    const jsonSchema = zodToJsonSchema(getToolByName('framlit_apply_operations')!.schema);
    expect((jsonSchema.required as string[]).slice().sort()).toEqual(['expectedRevision', 'operations', 'projectId']);

    const props = jsonSchema.properties as Record<string, Record<string, unknown>>;
    expect(props.dryRun).toBeDefined();
    expect(props.operations.minItems).toBe(1);
    expect(props.operations.maxItems).toBe(100);

    const items = props.operations.items as { oneOf?: Array<{ properties: { op: { const: string } } }>; anyOf?: Array<{ properties: { op: { const: string } } }> };
    const variants = items.oneOf ?? items.anyOf ?? [];
    expect(variants.map((v) => v.properties.op.const).sort()).toEqual(
      [
        'update_node',
        'set_frame_range',
        'set_text',
        'add_keyframe',
        'update_keyframe',
        'remove_keyframe',
        'shift_track',
        'retime_track',
        'replace_composition',
        'set_canvas',
      ].sort()
    );
  });

  it('framlit_apply_operations teaches the read, dry run, apply, conflict loop', () => {
    const { description } = getToolByName('framlit_apply_operations')!;
    expect(description).toContain('framlit_get_document');
    expect(description).toContain('dryRun');
    expect(description).toContain('REVISION_CONFLICT');
    expect(description).toContain('currentRevision');
  });

  it('framlit_render_still takes 1 to 4 frames and states the render cost and watermark', () => {
    const tool = getToolByName('framlit_render_still')!;
    const props = zodToJsonSchema(tool.schema).properties as Record<string, Record<string, unknown>>;
    expect(props.frames.minItems).toBe(1);
    expect(props.frames.maxItems).toBe(4);
    expect(tool.description).toMatch(/costs a render/);
    expect(tool.description).toMatch(/watermark/i);
  });

  it('framlit_undo_operations has an optional expectedRevision, framlit_get_history has limit and offset', () => {
    const undo = zodToJsonSchema(getToolByName('framlit_undo_operations')!.schema);
    expect(undo.required).toEqual(['projectId']);
    expect((undo.properties as Record<string, unknown>).expectedRevision).toBeDefined();

    const history = zodToJsonSchema(getToolByName('framlit_get_history')!.schema);
    expect(Object.keys(history.properties as Record<string, unknown>).sort()).toEqual(['limit', 'offset', 'projectId']);
  });

  it('framlit_preview_code states no fixed expiry', () => {
    const { description } = getToolByName('framlit_preview_code')!;
    expect(description).not.toMatch(/24 ?h/);
  });

  it('every tool schema is a zod object', () => {
    for (const tool of TOOL_REGISTRY) {
      expect(tool.schema).toBeInstanceOf(z.ZodObject);
    }
  });
});
