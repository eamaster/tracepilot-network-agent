import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard } from '@tracepilot/shared';
import { CONFIG } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';

/**
 * Cloudflare Radar tool: Internet-wide context only
 * Data used under CC BY-NC 4.0 license
 */

const RadarToolInputSchema = z.object({
    target: z.string(),
    options: z.object({}).optional(),
});

export async function radarTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { target } = RadarToolInputSchema.parse(input);

    logger.info('Running Cloudflare Radar tool', { target });

    // Extract domain from target (if URL) - use parsed domain for cache key consistency
    let domain = target;
    try {
        const url = new URL(target.startsWith('http') ? target : `https://${target}`);
        domain = url.hostname;
    } catch {
        // Use target as-is if not a valid URL
    }

    // Check cache with versioned key (v2 for cache-busting)
    const cacheKey = `radar:v2:${domain}`;
    const cached = await env.KV.get(cacheKey);

    if (cached) {
        logger.info('Radar result from cache', { domain, cacheKey });
        return {
            success: true,
            requiresConfirmation: false,
            evidence: JSON.parse(cached),
            metadata: { duration: 0, cached: true },
        };
    }

    // For MVP, we'll query basic domain ranking/stats
    // Radar API endpoint for domain ranking
    const endpoint = `https://api.cloudflare.com/client/v4/radar/ranking/domain/${encodeURIComponent(domain)}`;

    try {
        const response = await fetch(endpoint, {
            headers: {
                Authorization: `Bearer ${env.CF_RADAR_TOKEN}`,
                'Content-Type': 'application/json',
            },
            signal: AbortSignal.timeout(CONFIG.TIMEOUT.RADAR_API),
        });

        if (!response.ok) {
            logger.warn('Radar API request failed', { domain, status: response.status });

            // Provide partial result
            return {
                success: true,
                requiresConfirmation: false,
                evidence: {
                    id: `radar-${Date.now()}`,
                    type: 'radar',
                    title: `Cloudflare Radar Context for ${domain}`,
                    sources: [
                        {
                            provider: 'Cloudflare Radar',
                            endpoint: 'https://api.cloudflare.com/client/v4/radar',
                            queriedAt: new Date().toISOString(),
                        },
                    ],
                    timestamp: new Date().toISOString(),
                    payload: {
                        domain,
                        available: false,
                        note: 'Radar data not available for this domain',
                    },
                    confidence: 'low',
                    notes:
                        'Cloudflare Radar provides internet-wide context only. This does NOT prove the specific site is down. Data used under CC BY-NC 4.0.',
                },
                metadata: { duration: Date.now() - new Date().getTime(), cached: false },
            };
        }

        const data: any = await response.json();

        // Gated debug logging (redacted)
        if (env.DEBUG_RADAR === 'true') {
            logger.info('Radar API response shape', {
                status: response.status,
                keys: Object.keys(data),
                resultKeys: data.result ? Object.keys(data.result) : null,
                rankType: typeof data.result?.rank,
                categoriesCount: data.result?.categories?.length,
            });
        }

        // Parse ranking data (handles older object shape and newer array shape)
        let globalRank: number | undefined;
        if (typeof data.result?.rank === 'number') {
            globalRank = data.result.rank;
        } else if (Array.isArray(data.result?.rank)) {
            // Find global popular rank if it's an array
            const popular = data.result.rank.find((r: any) => r.type === 'POPULAR' || r.type === 'GLOBAL');
            globalRank = popular?.rank;
        } else if (data.result?.rank?.global) {
            globalRank = data.result.rank.global;
        }

        const categories = data.result?.categories || [];

        const payload = {
            domain,
            ranking: globalRank ? { global: globalRank } : undefined,
            categories: categories.length > 0 ? categories : undefined,
            note: 'This shows internet-wide popularity and categorization, not site-specific availability',
            attribution: 'Powered by Cloudflare Radar (CC BY-NC 4.0)',
        };

        const evidence: EvidenceCard = {
            id: `radar-${Date.now()}`,
            type: 'radar',
            title: `Cloudflare Radar Context for ${domain}`,
            sources: [
                {
                    provider: 'Cloudflare Radar',
                    endpoint,
                    queriedAt: new Date().toISOString(),
                },
            ],
            timestamp: new Date().toISOString(),
            payload,
            confidence: 'med',
            notes:
                'Internet-wide context only. Does NOT indicate site-specific issues. Data: Cloudflare Radar (CC BY-NC 4.0)',
        };

        // Cache result
        await env.KV.put(cacheKey, JSON.stringify(evidence), {
            expirationTtl: CONFIG.CACHE_TTL.RADAR,
        });

        return {
            success: true,
            requiresConfirmation: false,
            evidence,
            metadata: { duration: Date.now() - new Date(evidence.timestamp).getTime(), cached: false },
        };
    } catch (error) {
        logger.error('Radar tool error', { domain, error: String(error) });

        return {
            success: false,
            requiresConfirmation: false,
            error: `Radar API error: ${error}`,
        };
    }
}
