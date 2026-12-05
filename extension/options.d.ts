export type ServerUrlValidationResult = { ok: true; url: string } | { ok: false; msg: string }

export declare function validateServerUrl(raw?: string | null): ServerUrlValidationResult
export declare function initOptionsPage(options?: { signal?: AbortSignal }): Promise<void>
