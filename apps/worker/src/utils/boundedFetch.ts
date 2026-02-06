/**
 * Bounded fetch helper with AbortController timeout
 * Prevents upstream API calls from hanging indefinitely
 */

/**
 * Custom error class for transient upstream failures
 * These should NOT cause immediate hard failures - callers should handle gracefully
 */
export class ToolTransientError extends Error {
    readonly transient = true;
    readonly status?: number;
    readonly cause?: unknown;

    constructor(message: string, status?: number, cause?: unknown) {
        super(message);
        this.name = 'ToolTransientError';
        this.status = status;
        this.cause = cause;
    }
}

/**
 * Check if HTTP status indicates transient failure
 * 429 = rate limiting, 5xx = server errors
 */
export function isTransientStatus(status: number): boolean {
    // Rate limiting
    if (status === 429) return true;

    // Server errors (should retry)
    if (status >= 500) return true;

    return false;
}

/**
 * Check if error is a transient upstream condition that should be retried
 * (not a hard failure)
 */
export function isTransientError(error: unknown): boolean {
    // Already a ToolTransientError
    if (error instanceof ToolTransientError) return true;

    const errorStr = String(error);

    // Timeout/abort errors
    if (errorStr.includes('abort') || errorStr.includes('timeout') ||
        (error instanceof Error && error.name === 'AbortError')) {
        return true;
    }

    // Network errors
    if (errorStr.includes('network') || errorStr.includes('ECONNREFUSED') ||
        errorStr.includes('fetch failed')) {
        return true;
    }

    return false;
}

export interface BoundedFetchOptions extends RequestInit {
    /** Timeout in milliseconds (default: 10000) */
    timeoutMs?: number;
    /** If true, throw ToolTransientError for transient HTTP statuses (429, 5xx) */
    throwOnTransient?: boolean;
}



export async function boundedFetch(
    url: string,
    options: BoundedFetchOptions = {},
    timeoutMs: number = 10000
): Promise<Response> {
    const { timeoutMs: optTimeoutMs, throwOnTransient, ...fetchOptions } = options;
    const effectiveTimeout = optTimeoutMs ?? timeoutMs;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
        const response = await fetch(url, {
            ...fetchOptions,
            signal: controller.signal,
        });

        // Optionally throw on transient HTTP statuses
        if (throwOnTransient && isTransientStatus(response.status)) {
            const text = await response.text().catch(() => '');
            throw new ToolTransientError(
                `HTTP ${response.status}: ${text.slice(0, 200)}`,
                response.status
            );
        }

        return response;
    } catch (error) {
        // Convert abort/network errors to ToolTransientError
        if (error instanceof Error && error.name === 'AbortError') {
            throw new ToolTransientError(`Request timed out after ${effectiveTimeout}ms`, undefined, error);
        }
        // Already a ToolTransientError, rethrow
        if (error instanceof ToolTransientError) {
            throw error;
        }
        // Network errors
        if (isTransientError(error)) {
            throw new ToolTransientError(
                `Network error: ${error instanceof Error ? error.message : String(error)}`,
                undefined,
                error
            );
        }
        throw error;
    } finally {
        clearTimeout(timeoutId);
    }
}

