import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';
import { RateLimiters } from '../utils/rate-limiter.js';
import { generateCacheKey, getCached, setCached, CacheTTL } from '../utils/cache.js';

/**
 * RIPEstat tool: Routing and registry context from RIPE NCC
 * Provides ASN, prefix, and routing information
 * Rate limit: 6-8 concurrent requests per IP
 */

const RIPEstatToolInputSchema = z.object({
    target: z.string(), // IP, ASN, or prefix
    options: z.object({}).optional(),
});

export async function ripestatTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { target } = RIPEstatToolInputSchema.parse(input);

    logger.info('Running RIPEstat tool', { target });

    // Extract resource identifier (IP/ASN/prefix)
    let resource = target;
    try {
        // If it's a URL, extract hostname first
        const url = new URL(target.startsWith('http') ? target : `https://${target}`);
        resource = url.hostname;
    } catch {
        // Use as-is if not a URL
    }

    // Check cache
    const cacheKey = generateCacheKey('ripestat', 'v1', resource);
    const cached = await getCached<EvidenceCard>(env.KV, cacheKey);

    if (cached) {
        logger.info('RIPEstat result from cache', { resource, cacheKey });
        return {
            success: true,
            requiresConfirmation: false,
            evidence: cached,
            metadata: { duration: 0, cached: true },
        };
    }

    // Use semaphore for concurrency control (max 6 concurrent)
    return await RateLimiters.ripestat.execute(async () => {
        const startTime = Date.now();

        try {
            // Query network-info data call for basic ASN/prefix context
            const endpoint = `https://stat.ripe.net/data/network-info/data.json?resource=${encodeURIComponent(
                resource
            )}`;

            const response = await fetch(endpoint, {
                headers: {
                    'Accept': 'application/json',
                },
                signal: AbortSignal.timeout(18000), // 18s timeout (increased from 10s)
            });

            if (!response.ok) {
                logger.warn('RIPEstat API request failed', { resource, status: response.status });

                return {
                    success: true,
                    requiresConfirmation: false,
                    evidence: createPartialEvidence(resource, 'RIPEstat data not available'),
                    metadata: { duration: Date.now() - startTime, cached: false },
                };
            }

            const data: any = await response.json();

            // Shape-only debug logging
            logger.info('RIPEstat API response shape', {
                status: response.status,
                topLevelKeys: Object.keys(data),
                dataKeys: data.data ? Object.keys(data.data) : null,
                hasAsns: !!data.data?.asns,
                hasPrefix: !!data.data?.prefix,
            });

            // Extract relevant fields
            const payload: any = {
                resource,
                available: data.status === 'ok',
            };

            if (data.data) {
                // ASN information
                if (data.data.asns && Array.isArray(data.data.asns) && data.data.asns.length > 0) {
                    payload.asn = data.data.asns[0].asn;
                    payload.asnHolder = data.data.asns[0].holder || undefined;
                }

                // Prefix information
                if (data.data.prefix) {
                    payload.prefix = data.data.prefix;
                }

                // Registry
                if (data.data.rir) {
                    payload.rir = data.data.rir;
                }
            }

            const evidence: EvidenceCard = {
                id: `ripestat-${Date.now()}`,
                observer: 'external-provider',
                type: 'ripestat',
                title: `RIPEstat Routing Context for ${resource}`,
                sources: [
                    {
                        provider: 'RIPE NCC',
                        endpoint,
                        queriedAt: new Date().toISOString(),
                    },
                ],
                timestamp: new Date().toISOString(),
                payload,
                confidence: data.status === 'ok' && payload.asn ? 'med' : 'low',
                notes:
                    'RIPEstat provides routing and registry context. This shows network-level information, not site-specific availability.',
            };

            // Cache result
            await setCached(env.KV, cacheKey, evidence, CacheTTL.RIPESTAT);

            return {
                success: true,
                requiresConfirmation: false,
                evidence,
                metadata: { duration: Date.now() - startTime, cached: false },
            };
        } catch (error) {
            // v6: Timeout should NOT be hard failure - return low-confidence evidence instead
            const errorStr = String(error);
            const isTimeout = error instanceof Error &&
                (error.name === 'AbortError' || error.name === 'TimeoutError' ||
                    errorStr.includes('timeout') || errorStr.includes('abort'));

            if (isTimeout) {
                logger.warn('RIPEstat timed out, returning low-confidence evidence', { resource, error: errorStr });
                return {
                    success: true, // v6: SUCCESS with low-confidence, not failure
                    requiresConfirmation: false,
                    evidence: createPartialEvidence(resource, 'RIPEstat timed out (transient)'),
                    metadata: { duration: Date.now() - startTime, cached: false },
                };
            }

            logger.error('RIPEstat tool error', { resource, error: errorStr });

            return {
                success: false,
                requiresConfirmation: false,
                error: `RIPEstat API error: ${error}`,
            };
        }
    });
}

/**
 * Create partial evidence card when API is unavailable
 */
function createPartialEvidence(resource: string, note: string): EvidenceCard {
    return {
        id: `ripestat-${Date.now()}`,
        observer: 'external-provider',
        type: 'ripestat',
        title: `RIPEstat Routing Context for ${resource}`,
        sources: [
            {
                provider: 'RIPE NCC',
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload: {
            resource,
            available: false,
            note,
        },
        confidence: 'low',
        notes: 'RIPEstat data could not be retrieved.',
    };
}
