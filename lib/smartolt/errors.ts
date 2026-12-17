export class SmartOltApiError extends Error {
  readonly status: number;
  readonly errorCode: string | null;
  readonly retryAfterSeconds: number | null;
  readonly payload: unknown;

  constructor(
    message: string,
    status: number,
    errorCode: string | null = null,
    retryAfterSeconds: number | null = null,
    payload: unknown = null,
  ) {
    super(message);
    this.name = "SmartOltApiError";
    this.status = status;
    this.errorCode = errorCode;
    this.retryAfterSeconds = retryAfterSeconds;
    this.payload = payload;
  }
}

export const isRetryableSmartOltError = (error: SmartOltApiError) => {
  if (error.status === 429 || error.status === 409) return true;
  if (error.errorCode === "onu_busy") return true;
  return error.status === 400 && /already in progress/i.test(error.message);
};
