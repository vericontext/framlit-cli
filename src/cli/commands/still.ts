/**
 * `framlit still` - render up to four frames of a project as still images.
 *
 *   framlit still <projectId> --frames 0,30,60 [--dry-run]
 *
 * Each frame is a non-negative integer below the canvas durationInFrames.
 * Renders cost; the free plan's stills are watermarked. --dry-run prints
 * the request and sends nothing.
 */

import { FramlitClient } from '../../api/client.js';
import * as handlers from '../../core/handlers.js';
import { detectOutputMode, formatOutput, formatError } from '../output.js';
import { EXIT } from '../exit-codes.js';
import { ValidationError, parseNonNegativeInt, validateResourceId } from '../validation.js';

const MAX_FRAMES = 4;

function exitInvalidArg(message: string, output?: string): never {
  console.error(formatError(message, detectOutputMode(output), 'INVALID_ARGUMENT'));
  process.exit(EXIT.INVALID_ARGS);
}

/** "0,30,60" -> [0, 30, 60]; 1 to 4 non-negative integers. */
export function parseFrames(value: unknown): number[] {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('--frames is required: 1 to 4 comma-separated frame numbers, for example --frames 0,30,60');
  }
  const parts = value.split(',');
  if (parts.length > MAX_FRAMES) {
    throw new ValidationError(`--frames takes at most ${MAX_FRAMES} frames (got ${parts.length})`);
  }
  return parts.map((part) => parseNonNegativeInt(part, '--frames'));
}

export async function cmdStill(
  args: string[],
  options: Record<string, unknown>,
  getApiKey: () => string,
): Promise<void> {
  const outputFlag = options.output as string | undefined;
  const mode = detectOutputMode(outputFlag);

  const projectId = args[0];
  if (!projectId) exitInvalidArg('Usage: framlit still <projectId> --frames 0,30,60', outputFlag);
  validateResourceId(projectId, 'projectId');
  const frames = parseFrames(options.frames);

  if (options['dry-run']) {
    console.log(formatOutput(
      { projectId, frames },
      `[dry-run] would POST /api/mcp/projects/${projectId}/still for frames ${frames.join(', ')}`,
      mode,
    ));
    return;
  }

  const result = await handlers.handleRenderStill(new FramlitClient(getApiKey()), { projectId, frames });
  console.log(formatOutput(result.data, result.message, mode));
  // Every frame failed: the answer is printed, the exit code says so.
  if (result.isError) process.exit(EXIT.API_ERROR);
}
