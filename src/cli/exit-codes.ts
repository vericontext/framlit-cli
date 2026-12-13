/**
 * CLI Exit Codes
 *
 * Meaningful exit codes for agent retry/debugging logic.
 */

export const EXIT = {
  SUCCESS: 0,
  GENERAL_ERROR: 1,
  INVALID_ARGS: 2,
  AUTH_REQUIRED: 3,
  API_ERROR: 4,
  REVISION_CONFLICT: 5,
} as const;

export type ExitCode = typeof EXIT[keyof typeof EXIT];

/**
 * Error code strings for structured JSON error responses. The named codes
 * are the ones the CLI produces itself; any other server code (for example
 * NOTHING_TO_UNDO) passes through unchanged.
 */
export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'AUTH_REQUIRED'
  | 'INSUFFICIENT_CREDITS'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'API_ERROR'
  | 'UNKNOWN_COMMAND'
  | 'VALIDATION_ERROR'
  | 'REVISION_CONFLICT'
  | (string & {});

/**
 * Map error code to exit code.
 *
 * Exit 2 promises that the input was refused before any request, so a code
 * the server answered (`fromServer`, for example its VALIDATION_ERROR) exits
 * 4 like every other API error, still reported under its own code.
 */
export function exitCodeForError(code: ErrorCode, fromServer = false): ExitCode {
  switch (code) {
    case 'INVALID_ARGUMENT':
    case 'VALIDATION_ERROR':
    case 'UNKNOWN_COMMAND':
      return fromServer ? EXIT.API_ERROR : EXIT.INVALID_ARGS;
    case 'AUTH_REQUIRED':
      return EXIT.AUTH_REQUIRED;
    case 'REVISION_CONFLICT':
      return EXIT.REVISION_CONFLICT;
    default:
      return EXIT.API_ERROR;
  }
}
