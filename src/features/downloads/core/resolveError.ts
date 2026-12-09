export type ResolveErrorStage =
  | 'validation'
  | 'origin_check'
  | 'url_normalize'
  | 'allowlist'
  | 'extractor'
  | 'music_match'
  | 'stream_sign'
  | 'stream_proxy'
  | 'network';

export interface DownloadApiErrorPayload {
  error: string;
  message: string;
  errorCode: string;
  stage: ResolveErrorStage;
  httpStatus: number;
  upstreamStatus?: number;
  platform?: string;
}

export class ResolveStageError extends Error {
  readonly stage: ResolveErrorStage;
  readonly errorCode: string;
  readonly httpStatus: number;
  readonly upstreamStatus?: number;
  readonly platform?: string;

  constructor(opts: {
    message: string;
    stage: ResolveErrorStage;
    errorCode: string;
    httpStatus?: number;
    upstreamStatus?: number;
    platform?: string;
  }) {
    super(opts.message);
    this.name = 'ResolveStageError';
    this.stage = opts.stage;
    this.errorCode = opts.errorCode;
    this.httpStatus = opts.httpStatus ?? 422;
    this.upstreamStatus = opts.upstreamStatus;
    this.platform = opts.platform;
  }

  toPayload(): DownloadApiErrorPayload {
    return {
      error: this.message,
      message: this.message,
      errorCode: this.errorCode,
      stage: this.stage,
      httpStatus: this.httpStatus,
      ...(this.upstreamStatus !== undefined ? {upstreamStatus: this.upstreamStatus} : {}),
      ...(this.platform ? {platform: this.platform} : {}),
    };
  }
}

export function normalizeToStageError(
  err: unknown,
  fallbackStage: ResolveErrorStage,
  fallbackCode = 'RESOLVE_FAILED',
  platform?: string,
): ResolveStageError {
  if (err instanceof ResolveStageError) {
    if (platform && !err.platform) {
      return new ResolveStageError({
        message: err.message,
        stage: err.stage,
        errorCode: err.errorCode,
        httpStatus: err.httpStatus,
        upstreamStatus: err.upstreamStatus,
        platform,
      });
    }
    return err;
  }

  const rawMsg = err instanceof Error ? err.message : 'Failed to process media request.';
  const httpMatch = rawMsg.match(/HTTP\s+(\d{3})/i);
  const upstreamStatus = httpMatch?.[1] ? Number.parseInt(httpMatch[1], 10) : undefined;
  const isAbort =
    (err instanceof Error && err.name === 'AbortError') || /aborted|timed?\s*out/i.test(rawMsg);

  return new ResolveStageError({
    message: isAbort
      ? 'Upstream service timed out while analyzing this link. Please try again.'
      : rawMsg,
    stage: isAbort ? 'network' : fallbackStage,
    errorCode: isAbort ? 'UPSTREAM_TIMEOUT' : fallbackCode,
    httpStatus: isAbort ? 504 : 422,
    upstreamStatus,
    platform,
  });
}
