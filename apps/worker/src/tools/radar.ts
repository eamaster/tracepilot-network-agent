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

/**
 * Tolerant extraction of global rank from Radar API response
 * Checks multiple candidate paths without fabricating data
 */
function extractGlobalRank(data: any): number | undefined {
    // Path 1: data.result.rank as number
    if (typeof data?.result?.rank === 'number') {
        return data.result.rank;
    }

    // Path 2: data.result.rank as array (find POPULAR or GLOBAL type)
    if (Array.isArray(data?.result?.rank)) {
        const popularEntry = data.result.rank.find(
            (r: any) => r.type === 'POPULAR' || r.type === 'GLOBAL'
        );
        if (typeof popularEntry?.rank === 'number') {
            return popularEntry.rank;
        }
    }

    // Path 3: data.result.rank.global
    if (typeof data?.result?.rank?.global === 'number') {
        return data.result.rank.global;
    }

    // Path 4: data.result.ranking.global
    if (typeof data?.result?.ranking?.global === 'number') {
        return data.result.ranking.global;
    }

    // Path 5: data.result.ranking.rank (if number)
    if (typeof data?.result?.ranking?.rank === 'number') {
        return data.result.ranking.rank;
    }

    // Path 6: data.result[0].rank (if result is array)
    if (Array.isArray(data?.result) && data.result.length > 0) {
        if (typeof data.result[0]?.rank === 'number') {
            return data.result[0].rank;
        }
    }

    // Path 7: data.result[0].ranking.global (if result is array)
    if (Array.isArray(data?.result) && data.result.length > 0) {
        if (typeof data.result[0]?.ranking?.global === 'number') {
            return data.result[0].ranking.global;
        }
    }

    return undefined;
}

/**
 * Tolerant extraction of categories from Radar API response
 * Checks multiple candidate paths without fabricating data
 */
function extractCategories(data: any): string[] | undefined {
    // Path 1: data.result.categories (array of strings)
    if (Array.isArray(data?.result?.categories)) {
        const filtered = data.result.categories.filter((c: any) => typeof c === 'string');
        if (filtered.length > 0) {
            return filtered;
        }
    }

    // Path 2: data.result.category (single string -> wrap into array)
    if (typeof data?.result?.category === 'string') {
        return [data.result.category];
    }

    // Path 3: data.result[0].categories (if result is array)
    if (Array.isArray(data?.result) && data.result.length > 0) {
        if (Array.isArray(data.result[0]?.categories)) {
            const filtered = data.result[0].categories.filter((c: any) => typeof c === 'string');
            if (filtered.length > 0) {
                return filtered;
            }
        }
    }

    return undefined;
}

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
                    observer: 'external-provider',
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

        // Gated debug logging - shape only, never full JSON
        if (env.DEBUG_RADAR === 'true') {
            const debugInfo: any = {
                status: response.status,
                topLevelKeys: Object.keys(data),
            };

            if (data.result) {
                debugInfo.resultType = Array.isArray(data.result) ? 'array' : typeof data.result;
                debugInfo.resultKeys = Array.isArray(data.result) ? `array[${data.result.length}]` : Object.keys(data.result);

                // Check for ranking structure
                if (data.result.ranking) {
                    debugInfo.rankingKeys = Object.keys(data.result.ranking);
                }

                // Check rank field
                if (data.result.rank !== undefined) {
                    debugInfo.rankType = Array.isArray(data.result.rank) ? `array[${data.result.rank.length}]` : typeof data.result.rank;
                }

                // Check categories
                if (data.result.categories !== undefined) {
                    debugInfo.categoriesType = Array.isArray(data.result.categories) ? `array[${data.result.categories.length}]` : typeof data.result.categories;
                }

                // If result is array, show first element keys
                if (Array.isArray(data.result) && data.result.length > 0) {
                    debugInfo.firstElementKeys = Object.keys(data.result[0]);
                }
            }

            logger.info('Radar API response shape', debugInfo);
        }

        // Use tolerant extraction helpers
        const globalRank = extractGlobalRank(data);
        const categories = extractCategories(data);

        // Determine appropriate note based on what data was found
        let note = 'This shows internet-wide popularity and categorization, not site-specific availability';
        if (!globalRank && !categories) {
            note = 'No ranking or category data available for this domain via current Radar endpoint. This is normal for less-popular domains.';
        } else if (!globalRank) {
            note = 'Categories found, but no global ranking available for this domain. This is common for niche sites.';
        } else if (!categories) {
            note = 'Global ranking found, but no categories assigned for this domain.';
        }

        const payload = {
            domain,
            ranking: globalRank ? { global: globalRank } : undefined,
            categories: categories?.length ? categories : undefined,
            note,
            attribution: 'Powered by Cloudflare Radar (CC BY-NC 4.0)',
        };

        const evidence: EvidenceCard = {
            id: `radar-${Date.now()}`,
            observer: 'external-provider',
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
