/**
 * Bounded fetch helper with AbortController timeout
 * Prevents upstream API calls from hanging indefinitely
 */

export async function boundedFetch(
    url: string,
    options: RequestInit = {},
    timeoutMs: number = 10000
): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(url, {
            ...options,
            signal: controller.signal,
        });
        return response;
    } finally {
        clearTimeout(timeoutId);
    }
}

/**
 * Check if error is a transient upstream condition that should be retried
 * (not a hard failure)
 */
export function isTransientError(error: unknown): boolean {
    const errorStr = String(error);

    // Timeout/abort errors
    if (errorStr.includes('abort') || errorStr.includes('timeout')) {
        return true;
    }

    // Network errors
    if (errorStr.includes('network') || errorStr.includes('ECONNREFUSED')) {
        return true;
    }

    return false;
}

/**
 * Check if HTTP status indicates transient failure
 */
export function isTransientStatus(status: number): boolean {
    // Rate limiting
    if (status === 429) return true;

    // Server errors (should retry)
    if (status >= 500) return true;

    return false;
}
