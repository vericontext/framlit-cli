/**
 * `framlit node` - the nodes of a project's document.
 *
 * Subcommands:
 *   framlit node list <projectId>
 *   framlit node update <projectId> <nodeId> [--x <n>] [--y <n>] [--width <n>] [--height <n>] [--rotation <deg>] [--expected-revision <n>] [--dry-run]
 *
 * `node update` sends one update_node operation. Negative numbers need the
 * `=` form (`--x=-10`). Without --expected-revision the project's current
 * revision is read first. --dry-run prints the request and sends nothing.
 */

import { FramlitClient } from '../../api/client.js';
import type { Operation } from '../../api/client.js';
import * as handlers from '../../core/handlers.js';
import { detectOutputMode, formatOutput, formatError } from '../output.js';
import { EXIT } from '../exit-codes.js';
import { parseFiniteNumber, validateResourceId } from '../validation.js';
import { CLI_CLIENT_NAME, expectedRevisionFlag, resolveExpectedRevision } from './ops.js';

type NodePatch = Extract<Operation, { op: 'update_node' }>['patch'];

const PATCH_FLAGS = ['x', 'y', 'width', 'height', 'rotation'] as const;

function exitInvalidArg(message: string, output?: string): never {
  console.error(formatError(message, detectOutputMode(output), 'INVALID_ARGUMENT'));
  process.exit(EXIT.INVALID_ARGS);
}

export async function cmdNode(
  args: string[],
  options: Record<string, unknown>,
  getApiKey: () => string,
): Promise<void> {
  const sub = args[0];
  const outputFlag = options.output as string | undefined;
  const mode = detectOutputMode(outputFlag);

  switch (sub) {
    case 'list': {
      const projectId = args[1];
      if (!projectId) exitInvalidArg('Usage: framlit node list <projectId>', outputFlag);
      validateResourceId(projectId, 'projectId');
      const result = await handlers.handleListNodes(new FramlitClient(getApiKey()), { projectId });
      console.log(formatOutput(result.data, result.message, mode));
      return;
    }

    case 'update': {
      const projectId = args[1];
      const nodeId = args[2];
      if (!projectId || !nodeId) {
        exitInvalidArg('Usage: framlit node update <projectId> <nodeId> [--x <n>] [--y <n>] [--width <n>] [--height <n>] [--rotation <deg>]', outputFlag);
      }
      validateResourceId(projectId, 'projectId');
      validateResourceId(nodeId, 'nodeId');

      const patch: NodePatch = {};
      for (const flag of PATCH_FLAGS) {
        if (options[flag] !== undefined) patch[flag] = parseFiniteNumber(options[flag], `--${flag}`);
      }
      if (Object.keys(patch).length === 0) {
        exitInvalidArg('Pass at least one of --x, --y, --width, --height, --rotation (negative numbers as --x=-10)', outputFlag);
      }
      const given = expectedRevisionFlag(options);
      const operations: Operation[] = [{ op: 'update_node', id: nodeId, patch }];

      if (options['dry-run']) {
        console.log(formatOutput(
          { projectId, expectedRevision: given, operations },
          `[dry-run] would POST /api/mcp/projects/${projectId}/operations with update_node ${nodeId} ${JSON.stringify(patch)}`,
          mode,
        ));
        return;
      }

      const client = new FramlitClient(getApiKey());
      const expectedRevision = await resolveExpectedRevision(client, projectId, given);
      const result = await handlers.handleApplyOperations(client, { projectId, expectedRevision, operations }, CLI_CLIENT_NAME);
      console.log(formatOutput(result.data, result.message, mode));
      return;
    }

    default:
      exitInvalidArg('Usage: framlit node <list|update> <projectId>', outputFlag);
  }
}
