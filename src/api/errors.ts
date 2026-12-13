/**
 * Framlit API errors
 *
 * FramlitApiError carries what the API answered (HTTP status, server code,
 * details) so callers classify failures by code, never by message text.
 * describeError is the one place that turns any thrown value into the
 * `{ code, message, details? }` the CLI and the MCP server print.
 */

export interface FramlitApiErrorInit {
  /** The HTTP status of the answer, or 0 when no answer arrived (network failure). */
  status: number;
  /** The server's error code (for example REVISION_CONFLICT), when it sent one. */
  code?: string;
  /** The server's error details (for example `{ currentRevision }`), when it sent them. */
  details?: unknown;
}

export class FramlitApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;

  constructor(message: string, init: FramlitApiErrorInit) {
    super(message);
    this.name = 'FramlitApiError';
    this.status = init.status;
    if (init.code !== undefined) this.code = init.code;
    if (init.details !== undefined) this.details = init.details;
  }
}

export interface DescribedError {
  code: string;
  message: string;
  details?: unknown;
}

function currentRevisionOf(details: unknown): number | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  const value = (details as { currentRevision?: unknown }).currentRevision;
  return typeof value === 'number' ? value : undefined;
}

function codeFor(err: FramlitApiError): string {
  if (err.status === 401 || err.code === 'UNAUTHORIZED') return 'AUTH_REQUIRED';
  if (err.status === 404) return 'NOT_FOUND';
  if (err.status === 429) return 'RATE_LIMITED';
  return err.code ?? 'API_ERROR';
}

/**
 * Classify a thrown value:
 * - 401 or server code UNAUTHORIZED -> AUTH_REQUIRED
 * - 404 -> NOT_FOUND
 * - 429 -> RATE_LIMITED
 * - any other server code is passed through unchanged
 * - no server code (network failure, non-JSON answer, plain Error) -> API_ERROR
 */
export function describeError(err: unknown): DescribedError {
  if (err instanceof FramlitApiError) {
    const code = codeFor(err);
    let message = err.message;
    if (err.code === 'REVISION_CONFLICT') {
      const current = currentRevisionOf(err.details);
      if (current !== undefined && !message.includes(`revision ${current}`)) {
        message = `${message} The project is at revision ${current}.`;
      }
    }
    return err.details !== undefined ? { code, message, details: err.details } : { code, message };
  }
  if (err instanceof Error) return { code: 'API_ERROR', message: err.message };
  return { code: 'API_ERROR', message: typeof err === 'string' ? err : 'Unknown error' };
}
