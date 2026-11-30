import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';
import { RateLimiters } from '../utils/rate-limiter.js';
import { generateCacheKey, getCached, setCached, CacheTTL } from '../utils/cache.js';

/**
 * Certificate Transparency Search tool
 * Uses cert.sh (public CT log aggregator) - free, no auth required
 * Rate limited to respect fair use
 */

const CTSearchToolInputSchema = z.object({
    target: z.string(),
    options: z.object({}).optional(),
});

export async function ctSearchTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { target } = CTSearchToolInputSchema.parse(input);

    logger.info('Running CT Search tool', { target });

    // Extract hostname
    let hostname = target;
    try {
        const url = new URL(target.startsWith('http') ? target : `https://${target}`);
        hostname = url.hostname;
    } catch {
        // Use as-is
    }

    // Check cache
    const cacheKey = generateCacheKey('ct', 'v1', hostname);
    const cached = await getCached<EvidenceCard>(env.KV, cacheKey);

    if (cached) {
        logger.info('CT Search result from cache', { hostname, cacheKey });
        return {
            success: true,
            requiresConfirmation: false,
            evidence: cached,
            metadata: { duration: 0, cached: true },
        };
    }

    // Apply rate limiting
    const allowed = await RateLimiters.ctSearch.consume();
    if (!allowed) {
        logger.warn('CT Search rate limit exceeded');
        return {
            success: false,
            requiresConfirmation: false,
            error: 'CT Search rate limit exceeded.',
        };
    }

    const startTime = Date.now();

    try {
        // Use cert.sh JSON API
        const searchUrl = `https://crt.sh/?q=${encodeURIComponent(hostname)}&output=json`;

        const response = await fetch(searchUrl, {
            headers: {
                'User-Agent': 'TracePilot-NetworkAgent/1.0',
            },
            signal: AbortSignal.timeout(15000),
        });

        if (!response.ok) {
            logger.warn('CT Search request failed', { hostname, status: response.status });
            return {
                success: true,
                requiresConfirmation: false,
                evidence: createPartialEvidence(hostname, 'CT Search unavailable'),
                metadata: { duration: Date.now() - startTime, cached: false },
            };
        }

        const data: any = await response.json();

        // Shape-only logging
        logger.info('CT Search response shape', {
            resultCount: Array.isArray(data) ? data.length : 0,
        });

        // Analyze certificate issuances
        const payload: any = {
            hostname,
            totalCertificates: Array.isArray(data) ? data.length : 0,
        };

        if (Array.isArray(data) && data.length > 0) {
            // Get issuers
            const issuers = new Set<string>();
            const recentCerts: any[] = [];

            for (const cert of data.slice(0, 50)) {
                // Limit processing
                if (cert.issuer_name) {
                    issuers.add(cert.issuer_name);
                }

                // Track recent issuances (last 30 days)
                if (cert.entry_timestamp) {
                    const issued = new Date(cert.entry_timestamp);
                    const daysSince = (Date.now() - issued.getTime()) / (1000 * 60 * 60 * 24);

                    if (daysSince <= 30) {
                        recentCerts.push({
                            issued: cert.entry_timestamp,
                            issuer: cert.issuer_name,
                        });
                    }
                }
            }

            payload.uniqueIssuers = Array.from(issuers);
            payload.recentIssuances = recentCerts.length;

            // Flag suspicious patterns
            if (recentCerts.length > 10) {
                payload.suspiciousPattern = 'High recent issuance rate (>10 in 30 days)';
            }
        }

        const hasSuspiciousPattern = !!payload.suspiciousPattern;

        const evidence: EvidenceCard = {
            id: `ct-${Date.now()}`,
            observer: 'external-provider',
            type: 'tls', // Fold into tls type
            title: `Certificate Transparency for ${hostname}`,
            sources: [
                {
                    provider: 'crt.sh',
                    endpoint: searchUrl,
                    queriedAt: new Date().toISOString(),
                },
            ],
            timestamp: new Date().toISOString(),
            payload: {
                host: hostname,
                // Add ctSearch namespace
                ctSearch: payload,
            },
            confidence: hasSuspiciousPattern ? 'med' : 'low',
            notes:
                'Certificate Transparency logs show historical certificate issuances. Unusual patterns may indicate misconfigurations or security incidents.',
        };

        // Cache result
        await setCached(env.KV, cacheKey, evidence, CacheTTL.CT_SEARCH);

        return {
            success: true,
            requiresConfirmation: false,
            evidence,
            metadata: { duration: Date.now() - startTime, cached: false },
        };
    } catch (error) {
        logger.error('CT Search tool error', { hostname, error: String(error) });

        return {
            success: false,
            requiresConfirmation: false,
            error: `CT Search error: ${error}`,
        };
    }
}

/**
 * Create partial evidence when CT search unavailable
 */
function createPartialEvidence(hostname: string, note: string): EvidenceCard {
    return {
        id: `ct-${Date.now()}`,
        observer: 'external-provider',
        type: 'tls',
        title: `Certificate Transparency for ${hostname}`,
        sources: [
            {
                provider: 'crt.sh',
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload: {
            host: hostname,
            ctSearch: {
                available: false,
                note,
            },
        },
        confidence: 'low',
        notes: 'CT Search data could not be retrieved.',
    };
}
