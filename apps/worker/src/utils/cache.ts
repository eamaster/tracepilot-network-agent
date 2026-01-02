/**
 * Cache utilities for diagnostic tools
 * Provides standardized KV caching with versioned keys
 */

/**
 * Generate a versioned cache key
 */
export function generateCacheKey(toolName: string, version: string, identifier: string): string {
    // Normalize identifier (lowercase, trim)
    const normalized = identifier.toLowerCase().trim();
    return `${toolName}:${version}:${normalized}`;
}

/**
 * Get from KV cache with automatic JSON parsing
 */
export async function getCached<T>(
    kv: KVNamespace,
    key: string
): Promise<T | null> {
    const cached = await kv.get(key);
    if (!cached) return null;

    try {
        return JSON.parse(cached) as T;
    } catch {
        return null;
    }
}

/**
 * Set to KV cache with automatic JSON serialization
 */
export async function setCached<T>(
    kv: KVNamespace,
    key: string,
    value: T,
    ttlSeconds: number
): Promise<void> {
    await kv.put(key, JSON.stringify(value), {
        expirationTtl: ttlSeconds,
    });
}

/**
 * Standardized cache TTLs (in seconds)
 */
export const CacheTTL = {
    // Very short (minutes) - volatile data
    DNS_COMPARISON: 5 * 60,        // 5 minutes
    TCP_PROBE: 2 * 60,              // 2 minutes
    HTTP_PROBE: 5 * 60,             // 5 minutes

    // Short (hours) - moderately stable
    RIPESTAT: 12 * 60 * 60,         // 12 hours
    RDAP: 24 * 60 * 60,             // 24 hours
    REPUTATION: 6 * 60 * 60,        // 6 hours

    // Medium (hours to day) - relatively stable
    PEERINGDB: 24 * 60 * 60,        // 24 hours
    URLHAUS: 24 * 60 * 60,          // 24 hours
    CT_SEARCH: 6 * 60 * 60,         // 6 hours

    // Long (12-24 hours) - very stable
    SSL_LABS: 12 * 60 * 60,         // 12 hours
    SPAMHAUS_DATASET: 60 * 60,      // 1 hour (dataset fetch frequency)
    SPAMHAUS_CHECK: 10 * 60,        // 10 minutes (check results)
} as const;

/**
 * Helper to check if cached data is from dataset fetch
 */
export async function getDatasetFetchTime(
    kv: KVNamespace,
    datasetKey: string
): Promise<number | null> {
    const meta = await kv.get(`${datasetKey}:meta`);
    if (!meta) return null;

    try {
        const parsed = JSON.parse(meta);
        return parsed.fetchedAt || null;
    } catch {
        return null;
    }
}

/**
 * Helper to set dataset fetch time
 */
export async function setDatasetFetchTime(
    kv: KVNamespace,
    datasetKey: string,
    ttlSeconds: number
): Promise<void> {
    await kv.put(
        `${datasetKey}:meta`,
        JSON.stringify({ fetchedAt: Date.now() }),
        { expirationTtl: ttlSeconds }
    );
}
