/**
 * Framlit API Client
 * 
 * HTTP client for communicating with Framlit SaaS API.
 */

import { VERSION } from '../version.js';
import { FramlitApiError } from './errors.js';

const DEFAULT_BASE_URL = 'https://framlit.app';

export interface UserInfo {
  userId: string;
  planTier: string;
  creditsTotal: number;
  creditsUsed: number;
  creditsRemaining: number;
  limits: {
    maxProjects: number;
    maxRenderDuration: number;
    hasWatermark: boolean;
  };
}

export interface Project {
  id: string;
  name: string;
  code: string;
  format: 'landscape' | 'portrait' | 'square';
  duration: number;
  fps: number;
  /** The revision the project is at; typed operations send it back as expectedRevision. */
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface Template {
  id: string;
  name: string;
  description: string;
  code: string;
  thumbnailUrl: string;
  category: string;
  isOfficial: boolean;
}

export interface RenderResult {
  renderId: string;
  status: 'pending' | 'rendering' | 'completed' | 'failed';
  progress?: number;
  downloadUrl?: string;
  error?: string;
}

export interface GenerateCodeResult {
  code: string;
  creditsUsed: number;
  creditsRemaining: number;
  previewUrl?: string;
}

export interface PreviewResult {
  previewId: string;
  previewUrl: string;
  /** When the preview URL stops working, when the server states it. */
  expiresAt?: string;
}

export interface UploadAssetResult {
  url: string;
  path: string;
}

export class FramlitClient {
  private apiKey: string;
  private baseUrl: string;

  constructor(apiKey: string, baseUrl?: string) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl || process.env.FRAMLIT_API_URL || DEFAULT_BASE_URL;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    const response = await this.send(`${this.baseUrl}/api/mcp${endpoint}`, {
      ...options,
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        ...options.headers,
      },
    });
    return this.parseResponse<T>(response);
  }

  /** fetch, with a failure to reach the API turned into a FramlitApiError (status 0). */
  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, init);
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : undefined;
      const reason = cause ?? (error instanceof Error ? error.message : String(error));
      throw new FramlitApiError(`Could not reach the Framlit API at ${this.baseUrl}: ${reason}`, { status: 0 });
    }
  }

  /**
   * Read an answer as text and parse it as JSON without trusting it to be
   * JSON (a proxy or an outage can answer HTML). Throws FramlitApiError for
   * every failed answer and for a successful one that is not JSON; answers
   * the `data` of a successful one.
   */
  private async parseResponse<T>(response: Response): Promise<T> {
    const text = await response.text();
    let body: unknown;
    let isJson = true;
    try {
      body = JSON.parse(text);
    } catch {
      isJson = false;
    }
    const record = isJson && typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)
      : undefined;

    if (!response.ok) {
      if (!record) {
        throw new FramlitApiError(
          `Request failed with HTTP ${response.status} and an answer that is not JSON`,
          { status: response.status }
        );
      }
      const code = typeof record.code === 'string' ? record.code : undefined;
      let message = typeof record.error === 'string' && record.error
        ? record.error
        : `Request failed with HTTP ${response.status}`;
      // Upsell hints for the plan and credit codes.
      if (code === 'INSUFFICIENT_CREDITS') {
        message += '\n\nGet more credits at https://framlit.app/docs/pricing';
      } else if (code === 'PLAN_LIMIT_EXCEEDED') {
        message += '\n\nUpgrade to Editor Pro for more capacity at https://framlit.app/docs/pricing';
      }
      throw new FramlitApiError(message, { status: response.status, code, details: record.details });
    }

    if (!record) {
      throw new FramlitApiError(
        `The Framlit API answered HTTP ${response.status} with a body that is not JSON`,
        { status: response.status }
      );
    }
    return record.data as T;
  }

  /**
   * Get user info including credits and plan
   */
  async getUserInfo(): Promise<UserInfo> {
    return this.request<UserInfo>('/user');
  }

  /**
   * Generate Remotion code from a prompt
   */
  async generateCode(params: {
    prompt: string;
    format?: 'landscape' | 'portrait' | 'square';
    imageGen?: { enabled: boolean; model?: 'flux-schnell' | 'gpt-image-2' };
  }): Promise<GenerateCodeResult> {
    return this.request<GenerateCodeResult>('/generate-code', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  /**
   * Modify existing code based on instructions
   */
  async modifyCode(params: {
    code: string;
    instruction: string;
  }): Promise<GenerateCodeResult> {
    return this.request<GenerateCodeResult>('/modify-code', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  /**
   * List user's projects
   */
  async listProjects(): Promise<Project[]> {
    return this.request<Project[]>('/projects');
  }

  /**
   * Get a single project
   */
  async getProject(projectId: string): Promise<Project> {
    return this.request<Project>(`/projects/${encodeURIComponent(projectId)}`);
  }

  /**
   * Create a new project
   */
  async createProject(params: {
    name: string;
    code?: string;
    format?: 'landscape' | 'portrait' | 'square';
  }): Promise<Project> {
    return this.request<Project>('/projects', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  /**
   * Update an existing project
   */
  async updateProject(
    projectId: string,
    params: {
      name?: string;
      code?: string;
      /** With code, the project must still be at this revision (409 REVISION_CONFLICT otherwise). */
      expectedRevision?: number;
    }
  ): Promise<Project> {
    return this.request<Project>(`/projects/${encodeURIComponent(projectId)}`, {
      method: 'PUT',
      body: JSON.stringify(params),
    });
  }

  /**
   * Start video rendering
   */
  async renderVideo(projectId: string): Promise<RenderResult> {
    return this.request<RenderResult>('/render', {
      method: 'POST',
      body: JSON.stringify({ projectId }),
    });
  }

  /**
   * Get render status
   */
  async getRenderStatus(renderId: string): Promise<RenderResult> {
    return this.request<RenderResult>(`/render/${encodeURIComponent(renderId)}`);
  }

  /**
   * List templates
   */
  async listTemplates(params?: {
    category?: string;
    official?: boolean;
  }): Promise<Template[]> {
    const searchParams = new URLSearchParams();
    if (params?.category) searchParams.set('category', params.category);
    if (params?.official !== undefined) searchParams.set('official', String(params.official));
    
    const query = searchParams.toString();
    return this.request<Template[]>(`/templates${query ? `?${query}` : ''}`);
  }

  /**
   * Create a temporary preview
   */
  async createPreview(code: string): Promise<PreviewResult> {
    return this.request<PreviewResult>('/preview', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  }

  // -------------------------------------------------------------------------
  // Assets
  // -------------------------------------------------------------------------

  /**
   * Upload a single image so agent flows can reference it by URL.
   * Skips the shared `request` helper because multipart bodies must NOT
   * carry a `Content-Type: application/json` header - the runtime has to
   * set its own multipart boundary.
   */
  async uploadAsset(
    file: Buffer | Uint8Array,
    filename: string,
    mimeType: string,
  ): Promise<UploadAssetResult> {
    // Node 18+ ships a File implementation as a global alongside FormData.
    // Constructing with [file] avoids an extra Blob allocation.
    const form = new FormData();
    const blob = new Blob([new Uint8Array(file)], { type: mimeType });
    form.set('file', blob, filename);

    const response = await this.send(`${this.baseUrl}/api/mcp/assets/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'User-Agent': USER_AGENT,
      },
      body: form,
    });

    const data = await this.parseResponse<UploadAssetResult | undefined>(response);
    if (!data) {
      throw new FramlitApiError(`Upload answered HTTP ${response.status} without data`, {
        status: response.status,
      });
    }
    return data;
  }

  // -------------------------------------------------------------------------
  // Narrated ads (HyperFrame-style 3-stage pipeline: script → audio → code)
  // -------------------------------------------------------------------------

  /**
   * Generate a full narrated ad. Server runs script (Haiku) + audio
   * (Kokoro TTS with word timestamps) + storyboard (deterministic) + code
   * (Sonnet w/ extended thinking) and returns the final state. The
   * web variant streams SSE events; the MCP proxy buffers them so the
   * client gets a single response. ~90-180s wall time.
   *
   * Pro-only. Costs CREDIT_COSTS.narratedAdGeneration (5) + counts
   * against the monthly cap.
   */
  async generateNarratedAd(params: {
    brief: string;
    productImageUrl?: string | null;
    targetSeconds?: number;
    voiceId?: string;
    language?: 'en' | 'ko';
    brandDnaId?: string | null;
  }): Promise<NarratedAdResult> {
    return this.request<NarratedAdResult>('/narrated-ad/generate', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  /**
   * Monthly narrated-ad cap status. Free, instant. Useful as a
   * pre-flight before spending credits.
   */
  async getNarrationCap(): Promise<NarrationCapStatus> {
    return this.request<NarrationCapStatus>('/narrated-ad/cap');
  }

  /**
   * Stage outputs (script + audio + storyboard + code) for a narrated
   * ad project. JSON by default; pass format='md' for the markdown
   * bundle (returned as raw markdown, not JSON).
   */
  async getNarratedAdStages(
    projectId: string,
    format: 'json' | 'md' = 'json',
  ): Promise<NarratedAdStages | string> {
    if (format === 'md') {
      // Markdown export bypasses the JSON wrapper.
      const url = `${this.baseUrl}/api/mcp/narrated-ad/stages/${encodeURIComponent(projectId)}?format=md`;
      const res = await this.send(url, {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'User-Agent': USER_AGENT,
        },
      });
      if (!res.ok) {
        // Always throws for a failed answer, JSON or not.
        return this.parseResponse<never>(res);
      }
      return await res.text();
    }
    const result = await this.request<{ stages: NarratedAdStages }>(
      `/narrated-ad/stages/${encodeURIComponent(projectId)}`,
    );
    return result.stages;
  }

  // -------------------------------------------------------------------------
  // Brand DNA
  // -------------------------------------------------------------------------

  /**
   * Get the effective brand for the authenticated user (workspace brand
   * takes precedence over user-level). Free.
   */
  async getBrand(): Promise<BrandResult> {
    return this.request<BrandResult>('/brand');
  }

  /**
   * Upsert the user's personal brand profile. Free-tier caps are
   * enforced server-side (max 3 colors, no tone/do-nots/past-ads/
   * archetypes). Pro for everything.
   */
  async setBrand(payload: BrandPayload): Promise<{ brand: unknown }> {
    return this.request<{ brand: unknown }>('/brand', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  /**
   * Compile a Framlit Scene v1 into an editable project (no credits).
   * With projectId, the scene replaces that project's video.
   */
  async createScene(params: {
    scene: unknown;
    name?: string;
    projectId?: string;
    /** With projectId, the project must still be at this revision (409 REVISION_CONFLICT otherwise). */
    expectedRevision?: number;
  }): Promise<SceneResult> {
    return this.request<SceneResult>('/scenes', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  /** A project as a Framlit Scene v1, including edits made in the editor. */
  async getScene(projectId: string): Promise<SceneRead> {
    return this.request<SceneRead>(`/projects/${encodeURIComponent(projectId)}/scene`);
  }

  // -------------------------------------------------------------------------
  // Typed operations (document, operations, validate, history, undo, still)
  // -------------------------------------------------------------------------

  /** The project as a core document at its revision. Free. */
  async getDocument(projectId: string): Promise<DocumentResult> {
    return this.request<DocumentResult>(`/projects/${encodeURIComponent(projectId)}/document`);
  }

  /**
   * Apply a batch of operations to the revision the caller read, or answer
   * what it would do (dryRun). A project at another revision answers 409
   * REVISION_CONFLICT with details.currentRevision. Free.
   */
  async applyOperations(
    projectId: string,
    params: { expectedRevision: number; operations: Operation[]; dryRun?: boolean; client?: string }
  ): Promise<OperationsResult> {
    return this.request<OperationsResult>(`/projects/${encodeURIComponent(projectId)}/operations`, {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  /** The core's document rules and the product's code checks on the stored code. Free. */
  async validateProject(projectId: string): Promise<ValidateResult> {
    return this.request<ValidateResult>(`/projects/${encodeURIComponent(projectId)}/validate`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  /** Applied batches as summaries, newest first. Free. */
  async getHistory(projectId: string, params: { limit?: number; offset?: number } = {}): Promise<HistoryResult> {
    const searchParams = new URLSearchParams();
    if (params.limit !== undefined) searchParams.set('limit', String(params.limit));
    if (params.offset !== undefined) searchParams.set('offset', String(params.offset));
    const query = searchParams.toString();
    return this.request<HistoryResult>(
      `/projects/${encodeURIComponent(projectId)}/history${query ? `?${query}` : ''}`
    );
  }

  /**
   * Undo the newest batch by applying its inverse as a new batch. With
   * expectedRevision, the project must still be at that revision. Free.
   */
  async undoOperations(
    projectId: string,
    params: { expectedRevision?: number; client?: string } = {}
  ): Promise<UndoResult> {
    // The route reads a JSON body whenever it declares a schema, so `{}` at least.
    const body: { expectedRevision?: number; client?: string } = {};
    if (params.expectedRevision !== undefined) body.expectedRevision = params.expectedRevision;
    if (params.client !== undefined) body.client = params.client;
    return this.request<UndoResult>(`/projects/${encodeURIComponent(projectId)}/undo`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  /**
   * Render up to four frames of the stored code as still images and answer
   * a public URL per frame (watermarked on the free plan).
   */
  async renderStill(projectId: string, frames: number[]): Promise<StillResult> {
    return this.request<StillResult>(`/projects/${encodeURIComponent(projectId)}/still`, {
      method: 'POST',
      body: JSON.stringify({ frames }),
    });
  }
}

export interface SceneResult {
  projectId: string;
  editorUrl: string;
  previewUrl?: string;
  layers: number;
  durationInFrames: number;
}

export interface SceneRead {
  projectId: string;
  scene: Record<string, unknown>;
  /** false when the project was not compiled from a scene (layers and motion only). */
  complete: boolean;
}

const USER_AGENT = `framlit/${VERSION}`;

// ---------------------------------------------------------------------------
// Typed-operations types (mirroring ../framlit/lib/core/types.ts and
// ../framlit/lib/project/handlers.ts)
// ---------------------------------------------------------------------------

export type NodeType = 'text' | 'image' | 'shape' | 'video' | 'group' | 'code-composition';

export type OperationKind =
  | 'update_node'
  | 'set_frame_range'
  | 'set_text'
  | 'add_keyframe'
  | 'update_keyframe'
  | 'remove_keyframe'
  | 'shift_track'
  | 'retime_track'
  | 'replace_composition'
  | 'set_canvas';

export interface Canvas {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
}

/** One node of a project document. */
export interface DocumentNode {
  id: string;
  type: NodeType;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The frames the node is on screen, from the first to the last. */
  frameRange: [number, number];
  /** A locked node accepts no operation. */
  locked: boolean;
  /** The operations this node accepts. */
  capabilities: OperationKind[];
  /** False when update_node refuses a patch with x or y. Absent means it may move. */
  canMove?: boolean;
  /** False when update_node refuses a patch with width or height. Absent means it may be resized. */
  canResize?: boolean;
  label?: string;
  text?: string;
  src?: string;
  rotation?: number;
  zIndex?: number;
  groupId?: string;
  /** The Remotion code of a code-composition node. */
  code?: string;
}

export interface Keyframe {
  frame: number;
  x: number;
  y: number;
}

export type MotionSmoothing = 'raw' | 'smooth' | 'polished' | 'linear';
export type MotionEasing = 'linear' | 'easeInOut' | 'easeIn' | 'easeOut' | 'overshoot';

export interface MotionTrack {
  id: string;
  layerId: string;
  kind: 'position';
  frameRange: [number, number];
  rawPoints: Keyframe[];
  points: Keyframe[];
  smoothing: MotionSmoothing;
  easing?: MotionEasing;
  enabled: boolean;
}

export interface AssetRef {
  id: string;
  kind: 'image' | 'video' | 'audio' | 'font' | 'other';
  src: string;
}

/** A project as a core document. */
export interface ProjectDocument {
  schemaVersion: number;
  revision: number;
  canvas: Canvas;
  nodes: DocumentNode[];
  tracks: MotionTrack[];
  /** Every string of the code's COPY object by its path ("title", "beats[0].label"). */
  texts: Record<string, string>;
  assets: AssetRef[];
}

/** A track's timing, which the inverses of track operations carry. */
export interface TrackState {
  frameRange: [number, number];
  rawPoints: Keyframe[];
  points: Keyframe[];
  smoothing: MotionSmoothing;
  easing?: MotionEasing;
}

/** One typed operation, as POST operations accepts it. */
export type Operation =
  | {
      op: 'update_node';
      id: string;
      patch: { x?: number; y?: number; width?: number; height?: number; rotation?: number | null };
    }
  | { op: 'set_frame_range'; id: string; frameRange: [number, number] }
  | { op: 'set_text'; path: string; text: string }
  | { op: 'add_keyframe'; trackId: string; keyframe: Keyframe; restore?: TrackState }
  | {
      op: 'update_keyframe';
      trackId: string;
      index: number;
      frame?: number;
      x?: number;
      y?: number;
      restore?: TrackState;
    }
  | { op: 'remove_keyframe'; trackId: string; index: number; restore?: TrackState }
  | { op: 'shift_track'; trackId: string; by: number; restore?: TrackState }
  | { op: 'retime_track'; trackId: string; factor: number; restore?: TrackState }
  | { op: 'replace_composition'; id: string; code: string }
  | {
      op: 'set_canvas';
      width?: number;
      height?: number;
      fps?: number;
      durationInFrames?: number;
      keepSpanning?: string[];
    };

/** GET /projects/{id}/document */
export interface DocumentResult {
  projectId: string;
  revision: number;
  document: ProjectDocument;
  capabilities: { text: boolean; layers: boolean };
  schemaFound: boolean;
}

/** POST /projects/{id}/operations */
export interface OperationsResult {
  dryRun: boolean;
  revisionBefore: number;
  revisionAfter: number;
  descriptions: string[];
  report: unknown;
  checks: unknown;
  document: ProjectDocument;
}

/** POST /projects/{id}/validate */
export interface ValidateResult {
  revision: number;
  valid: boolean;
  report: unknown;
  checks: unknown;
}

/** One operation as history answers it: its kind and target, never its code or values. */
export type OperationSummary =
  | { op: 'update_node' | 'set_frame_range'; id: string }
  | { op: 'replace_composition'; id: string; codeLength: number }
  | { op: 'add_keyframe' | 'update_keyframe' | 'remove_keyframe' | 'shift_track' | 'retime_track'; trackId: string }
  | { op: 'set_text'; path: string }
  | { op: 'set_canvas' };

export type HistoryActor = { kind: 'human' } | { kind: 'agent'; apiKeyId: string; client?: string };

export interface HistoryEntry {
  id: string;
  revisionBefore: number;
  revisionAfter: number;
  actor: HistoryActor;
  description: string;
  operations: OperationSummary[];
  createdAt: string;
}

/** GET /projects/{id}/history */
export interface HistoryResult {
  revision: number;
  entries: HistoryEntry[];
  limit: number;
  offset: number;
  hasMore: boolean;
}

/** POST /projects/{id}/undo */
export interface UndoResult {
  undoneRevision: number;
  revisionBefore: number;
  revisionAfter: number;
  descriptions: string[];
  report: unknown;
  checks: unknown;
  document: ProjectDocument;
}

/** POST /projects/{id}/still */
export interface StillResult {
  revision: number;
  stills: Array<{ frame: number; url: string }>;
  errors: Array<{ frame: number; message: string }>;
}

// ---------------------------------------------------------------------------
// Narrated ad / Brand types
// ---------------------------------------------------------------------------

export interface NarratedAdResult {
  projectId: string;
  script: {
    text: string;
    beats: Array<{ sentenceIndex: number; intent: string; visualText?: string }>;
    estimatedSeconds: number;
    language: 'en' | 'ko';
  } | null;
  audio: {
    audioUrl: string;
    durationMs: number;
    wordCount: number;
    voiceId: string;
  } | null;
  storyboard: {
    scenes: Array<{
      sentenceIndex: number;
      intent: string;
      visualText?: string;
      anchorWord: string;
      startMs: number;
      endMs: number;
    }>;
    audioDurationMs: number;
    tailMs: number;
  } | null;
  code: { tsx: string };
  creditsCharged: number;
}

export interface NarrationCapStatus {
  cap: number;
  used: number;
  remaining: number;
  allowed: boolean;
  tier: 'free' | 'pro' | 'team';
}

export interface NarratedAdStages {
  script:
    | (Record<string, unknown> & { _meta?: { costUsd?: number; durationMs?: number } })
    | null;
  audio:
    | (Record<string, unknown> & { _meta?: { costUsd?: number; durationMs?: number } })
    | null;
  storyboard:
    | (Record<string, unknown> & { _meta?: { costUsd?: number; durationMs?: number } })
    | null;
  code:
    | (Record<string, unknown> & { _meta?: { costUsd?: number; durationMs?: number } })
    | null;
}

export interface BrandColor {
  name: string;
  hex: string;
  role?: string;
}

export interface BrandFont {
  heading: string | null;
  body: string | null;
}

export interface BrandToneExample {
  type: 'headline' | 'body' | 'cta';
  content: string;
}

export interface BrandPayload {
  brand_name?: string | null;
  logo_url?: string | null;
  brand_colors?: BrandColor[];
  brand_fonts?: BrandFont;
  tone_examples?: BrandToneExample[];
  do_nots?: string[];
  past_ad_urls?: string[];
  product_archetypes?: string[];
}

export interface BrandResult {
  brand: {
    source: string | null;
    brand_name: string | null;
    logo_url: string | null;
    brand_colors: BrandColor[];
    brand_fonts: BrandFont;
    tone_examples: BrandToneExample[];
    do_nots: string[];
    past_ad_urls: string[];
    product_archetypes: string[];
  };
  plan: {
    tier: string;
    brandVaultEnabled: boolean;
    brandLearningEnabled: boolean;
    freeColorLimit: number;
  };
}
