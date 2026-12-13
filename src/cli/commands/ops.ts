/**
 * `framlit ops` - apply typed operations to a project.
 *
 * Subcommands:
 *   framlit ops apply <projectId> --file <ops.json> | --json '<ops>' | --json -  [--expected-revision <n>] [--dry-run]
 *
 * The input is an array of operations or an object with an `operations`
 * array (the framlit_apply_operations arguments work as they are). Here
 * --dry-run asks the server what the batch would do and writes nothing.
 * Without --expected-revision the project's current revision is read first.
 */

import { readFileSync } from 'node:fs';
import { FramlitClient } from '../../api/client.js';
import type { Operation } from '../../api/client.js';
import * as handlers from '../../core/handlers.js';
import { operationsArraySchema } from '../../core/schemas.js';
import { detectOutputMode, formatOutput, formatError } from '../output.js';
import { EXIT } from '../exit-codes.js';
import { ValidationError, parseNonNegativeInt, validateResourceId, validateSafePath } from '../validation.js';

/** How this CLI names itself in a project's history. */
export const CLI_CLIENT_NAME = 'framlit-cli';

function exitInvalidArg(message: string, output?: string): never {
  console.error(formatError(message, detectOutputMode(output), 'INVALID_ARGUMENT'));
  process.exit(EXIT.INVALID_ARGS);
}

/** --expected-revision as a number, or undefined when the flag is absent. */
export function expectedRevisionFlag(options: Record<string, unknown>): number | undefined {
  const value = options['expected-revision'];
  return value === undefined ? undefined : parseNonNegativeInt(value, '--expected-revision');
}

/**
 * The revision to send: the one given, or the project's current revision
 * read from its document. The read is noted on stderr so stdout stays one
 * JSON document.
 */
export async function resolveExpectedRevision(
  client: FramlitClient,
  projectId: string,
  given: number | undefined,
): Promise<number> {
  if (given !== undefined) return given;
  const { revision } = await client.getDocument(projectId);
  process.stderr.write(`Using revision ${revision} (read from the project)\n`);
  return revision;
}

interface OpsInput {
  operations: Operation[];
  expectedRevision?: number;
  dryRun?: boolean;
}

/** Validate parsed input: an array of operations, or an object with an `operations` array. */
function parseOpsInput(raw: string): OpsInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ValidationError(`operations input is not valid JSON: ${error instanceof Error ? error.message : 'parse error'}`);
  }

  let candidate: unknown;
  let expectedRevision: number | undefined;
  let dryRun: boolean | undefined;
  if (Array.isArray(parsed)) {
    candidate = parsed;
  } else if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { operations?: unknown }).operations)) {
    const record = parsed as { operations: unknown; expectedRevision?: unknown; dryRun?: unknown };
    candidate = record.operations;
    if (record.expectedRevision !== undefined) {
      if (typeof record.expectedRevision !== 'number' || !Number.isSafeInteger(record.expectedRevision) || record.expectedRevision < 0) {
        throw new ValidationError('expectedRevision in the input must be a non-negative integer');
      }
      expectedRevision = record.expectedRevision;
    }
    if (record.dryRun !== undefined) {
      if (typeof record.dryRun !== 'boolean') throw new ValidationError('dryRun in the input must be a boolean');
      dryRun = record.dryRun;
    }
  } else {
    throw new ValidationError('operations input must be an array of operations or an object with an "operations" array');
  }

  const result = operationsArraySchema.safeParse(candidate);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map((p) => String(p)).join('.') : '(operations)';
      return `- ${path}: ${issue.message}`;
    });
    throw new ValidationError(`Invalid operations:\n${lines.join('\n')}`);
  }

  return {
    operations: result.data,
    ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    ...(dryRun !== undefined ? { dryRun } : {}),
  };
}

export async function cmdOps(
  args: string[],
  options: Record<string, unknown>,
  getApiKey: () => string,
): Promise<void> {
  const sub = args[0];
  const outputFlag = options.output as string | undefined;
  const mode = detectOutputMode(outputFlag);

  switch (sub) {
    case 'apply': {
      const projectId = args[1];
      if (!projectId) exitInvalidArg("Usage: framlit ops apply <projectId> --file <ops.json> | --json '<ops>' | --json -", outputFlag);
      validateResourceId(projectId, 'projectId');
      const flagRevision = expectedRevisionFlag(options);

      let raw: string;
      if (options.file) {
        const file = String(options.file);
        validateSafePath(file, '--file');
        raw = readFileSync(file, 'utf-8');
      } else if (typeof options.json === 'string' && options.json !== '') {
        raw = options.json === '-' ? readFileSync(0, 'utf-8') : options.json;
      } else {
        exitInvalidArg("Pass --file <ops.json>, --json '<ops>', or --json - (stdin)", outputFlag);
      }
      const input = parseOpsInput(raw);
      // The flag wins over a revision carried in the input.
      const given = flagRevision ?? input.expectedRevision;
      const dryRun = options['dry-run'] === true || input.dryRun === true;

      const client = new FramlitClient(getApiKey());
      const expectedRevision = await resolveExpectedRevision(client, projectId, given);
      const result = await handlers.handleApplyOperations(
        client,
        { projectId, expectedRevision, operations: input.operations, ...(dryRun ? { dryRun: true } : {}) },
        CLI_CLIENT_NAME,
      );
      console.log(formatOutput(result.data, result.message, mode));
      return;
    }

    default:
      exitInvalidArg('Usage: framlit ops apply <projectId> (--file <ops.json> | --json <ops> | --json -)', outputFlag);
  }
}
