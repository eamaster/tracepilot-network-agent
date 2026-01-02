import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';
import { RateLimiters } from '../utils/rate-limiter.js';
import { generateCacheKey, getCached, setCached, CacheTTL } from '../utils/cache.js';

/**
 * URLhaus tool: Malicious URL intelligence from abuse.ch
 * Requires URLHAUS_AUTH_KEY env var (free to obtain)
 * Deep diagnostics only
 */

const URLhausToolInputSchema = z.object({
    target: z.string(),
    options: z.object({}).optional(),
});

export async function urlhausTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { target } = URLhausToolInputSchema.parse(input);

    logger.info('Running URLhaus tool', { target });

    // Check if API key is configured
    if (!env.URLHAUS_AUTH_KEY) {
        logger.info('URLhaus API key not configured');
        return {
            success: true,
            requiresConfirmation: false,
            evidence: createUnconfiguredEvidence(target),
            metadata: { duration: 0, cached: false },
        };
    }

    // Normalize URL
    let url = target;
    try {
        const parsed = new URL(target.startsWith('http') ? target : `https://${target}`);
        url = parsed.href;
    } catch {
        // Use as-is
    }

    // Check cache
    const cacheKey = generateCacheKey('urlhaus', 'v1', url);
    const cached = await getCached<EvidenceCard>(env.KV, cacheKey);

    if (cached) {
        logger.info('URLhaus result from cache', { url, cacheKey });
        return {
            success: true,
            requiresConfirmation: false,
            evidence: cached,
            metadata: { duration: 0, cached: true },
        };
    }

    // Apply rate limiting
    const allowed = await RateLimiters.urlhaus.consume();
    if (!allowed) {
        logger.warn('URLhaus rate limit exceeded');
        return {
            success: false,
            requiresConfirmation: false,
            error: 'URLhaus rate limit exceeded. Please try again later.',
        };
    }

    const startTime = Date.now();

    try {
        // Query URLhaus API
        const response = await fetch('https://urlhaus-api.abuse.ch/v1/url/', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Auth-Key': env.URLHAUS_AUTH_KEY,
            },
            body: `url=${encodeURIComponent(url)}`,
            signal: AbortSignal.timeout(10000),
        });

        if (!response.ok) {
            logger.warn('URLhaus API request failed', { url, status: response.status });
            return {
                success: true,
                requiresConfirmation: false,
                evidence: createPartialEvidence(url, 'URLhaus query failed'),
                metadata: { duration: Date.now() - startTime, cached: false },
            };
        }

        const data: any = await response.json();

        // Shape-only logging
        logger.info('URLhaus response shape', {
            query_status: data.query_status,
            hasThreat: data.threat !== undefined,
            hasUrlStatus: data.url_status !== undefined,
        });

        // Extract threat information
        const payload: any = {
            url,
            queryStatus: data.query_status,
        };



        if (data.query_status === 'ok') {
            payload.threat = data.threat;
            payload.urlStatus = data.url_status;
            payload.dateAdded = data.date_added;
            payload.reporter = data.reporter;
            payload.tags = data.tags || [];

            // Malware samples
            if (data.payloads && Array.isArray(data.payloads)) {
                payload.malwareSamples = data.payloads.length;
            }
        }

        const isMalicious = data.query_status === 'ok' && data.url_status === 'online';

        const evidence: EvidenceCard = {
            id: `urlhaus-${Date.now()}`,
            type: 'threat',
            title: isMalicious ? `URLhaus: Malicious URL Detected` : `URLhaus Lookup for ${url}`,
            sources: [
                {
                    provider: 'URLhaus (abuse.ch)',
                    endpoint: 'https://urlhaus-api.abuse.ch/v1/url/',
                    queriedAt: new Date().toISOString(),
                },
            ],
            timestamp: new Date().toISOString(),
            payload,
            confidence: isMalicious ? 'high' : 'low',
            notes: isMalicious
                ? 'URLhaus indicates this URL is associated with malicious activity. Exercise extreme caution.'
                : data.query_status === 'no_results'
                    ? 'URL not found in URLhaus database (likely clean or not yet reported).'
                    : 'URLhaus data available but URL status unclear.',
        };

        // Cache result
        await setCached(env.KV, cacheKey, evidence, CacheTTL.URLHAUS);

        return {
            success: true,
            requiresConfirmation: false,
            evidence,
            metadata: { duration: Date.now() - startTime, cached: false },
        };
    } catch (error) {
        logger.error('URLhaus tool error', { url, error: String(error) });

        return {
            success: false,
            requiresConfirmation: false,
            error: `URLhaus error: ${error}`,
        };
    }
}

/**
 * Create evidence when API key not configured
 */
function createUnconfiguredEvidence(url: string): EvidenceCard {
    return {
        id: `urlhaus-${Date.now()}`,
        type: 'threat',
        title: 'URLhaus Not Configured',
        sources: [
            {
                provider: 'URLhaus (abuse.ch)',
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload: {
            url,
            configured: false,
            note: 'URLhaus requires an API key. Obtain a free Auth-Key from https://urlhaus.abuse.ch/api/',
        },
        confidence: 'low',
        notes: 'URLhaus threat intelligence is not enabled. Configure URLHAUS_AUTH_KEY environment variable.',
    };
}

/**
 * Create partial evidence when query fails
 */
function createPartialEvidence(url: string, note: string): EvidenceCard {
    return {
        id: `urlhaus-${Date.now()}`,
        type: 'threat',
        title: `URLhaus Lookup for ${url}`,
        sources: [
            {
                provider: 'URLhaus (abuse.ch)',
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload: {
            url,
            available: false,
            note,
        },
        confidence: 'low',
        notes: 'URLhaus data could not be retrieved.',
    };
}
