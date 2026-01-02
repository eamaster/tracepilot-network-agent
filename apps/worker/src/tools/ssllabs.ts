import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';
import { RateLimiters } from '../utils/rate-limiter.js';
import { generateCacheKey, getCached, setCached, CacheTTL } from '../utils/cache.js';

/**
 * SSL Labs tool: Comprehensive TLS assessment
 * Very slow (assessments take minutes), rate limited, deep diagnostics only
 */

const SSLLabsToolInputSchema = z.object({
    target: z.string(),
    options: z.object({}).optional(),
});

export async function sslLabsTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { target } = SSLLabsToolInputSchema.parse(input);

    logger.info('Running SSL Labs tool', { target });

    // Extract hostname
    let hostname = target;
    try {
        const url = new URL(target.startsWith('http') ? target : `https://${target}`);
        hostname = url.hostname;
    } catch {
        // Use as-is
    }

    // Check cache
    const cacheKey = generateCacheKey('ssllabs', 'v1', hostname);
    const cached = await getCached<EvidenceCard>(env.KV, cacheKey);

    if (cached) {
        logger.info('SSL Labs result from cache', { hostname, cacheKey });
        return {
            success: true,
            requiresConfirmation: false,
            evidence: cached,
            metadata: { duration: 0, cached: true },
        };
    }

    // Apply rate limiting
    const allowed = await RateLimiters.sslLabs.consume();
    if (!allowed) {
        logger.warn('SSL Labs rate limit exceeded');
        return {
            success: false,
            requiresConfirmation: false,
            error: 'SSL Labs rate limit exceeded. This tool is rate-limited due to slow assessment times.',
        };
    }

    const startTime = Date.now();

    try {
        // Start assessment (fromCache=on to avoid new scan if recent exists)
        const analyzeUrl = `https://api.ssllabs.com/api/v3/analyze?host=${encodeURIComponent(
            hostname
        )}&fromCache=on&maxAge=24`;

        const response = await fetch(analyzeUrl, {
            signal: AbortSignal.timeout(30000), // 30s timeout for API call
        });

        if (!response.ok) {
            logger.warn('SSL Labs API request failed', { hostname, status: response.status });
            return {
                success: true,
                requiresConfirmation: false,
                evidence: createPartialEvidence(hostname, 'SSL Labs assessment unavailable'),
                metadata: { duration: Date.now() - startTime, cached: false },
            };
        }

        const data: any = await response.json();

        // Shape-only logging
        logger.info('SSL Labs response shape', {
            status: data.status,
            hasEndpoints: !!data.endpoints,
            endpointCount: data.endpoints?.length,
        });

        // Extract minimal actionable fields
        const payload: any = {
            host: hostname,
            status: data.status,
        };

        if (data.endpoints && data.endpoints.length > 0) {
            const endpoint = data.endpoints[0];

            if (endpoint.grade) {
                payload.grade = endpoint.grade;
            }

            if (endpoint.details) {
                // Certificate info
                if (endpoint.details.cert) {
                    payload.certExpiry = new Date(endpoint.details.cert.notAfter).toISOString();
                }

                // Protocol support
                if (endpoint.details.protocols) {
                    payload.protocols = endpoint.details.protocols.map((p: any) => `${p.name} ${p.version}`);
                }

                // Weaknesses summary
                if (endpoint.details.vulnBeast || endpoint.details.poodle || endpoint.details.heartbleed) {
                    payload.vulnerabilities = [];
                    if (endpoint.details.vulnBeast) payload.vulnerabilities.push('BEAST');
                    if (endpoint.details.poodle) payload.vulnerabilities.push('POODLE');
                    if (endpoint.details.heartbleed) payload.vulnerabilities.push('Heartbleed');
                }
            }
        }

        const hasIssues = payload.grade && ['C', 'D', 'E', 'F', 'T'].includes(payload.grade);

        const evidence: EvidenceCard = {
            id: `ssllabs-${Date.now()}`,
            type: 'tls', // Fold into tls type
            title: `SSL Labs Assessment for ${hostname}`,
            sources: [
                {
                    provider: 'SSL Labs',
                    endpoint: analyzeUrl,
                    queriedAt: new Date().toISOString(),
                },
            ],
            timestamp: new Date().toISOString(),
            payload: {
                host: hostname,
                // Add sslLabs namespace
                sslLabs: payload,
            },
            confidence: hasIssues ? 'high' : 'med',
            notes:
                'SSL Labs assessment may take several minutes. This shows cached results if available. Deep configuration issues require manual review at ssllabs.com.',
        };

        // Cache result
        await setCached(env.KV, cacheKey, evidence, CacheTTL.SSL_LABS);

        return {
            success: true,
            requiresConfirmation: false,
            evidence,
            metadata: { duration: Date.now() - startTime, cached: false },
        };
    } catch (error) {
        logger.error('SSL Labs tool error', { hostname, error: String(error) });

        return {
            success: false,
            requiresConfirmation: false,
            error: `SSL Labs error: ${error}`,
        };
    }
}

/**
 * Create partial evidence when assessment unavailable
 */
function createPartialEvidence(hostname: string, note: string): EvidenceCard {
    return {
        id: `ssllabs-${Date.now()}`,
        type: 'tls',
        title: `SSL Labs Assessment for ${hostname}`,
        sources: [
            {
                provider: 'SSL Labs',
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload: {
            host: hostname,
            sslLabs: {
                available: false,
                note,
            },
        },
        confidence: 'low',
        notes: 'SSL Labs assessment could not be retrieved.',
    };
}
