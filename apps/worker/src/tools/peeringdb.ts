import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';
import { RateLimiters } from '../utils/rate-limiter.js';
import { generateCacheKey, getCached, setCached, CacheTTL } from '../utils/cache.js';

/**
 * PeeringDB tool: Network peering and interconnection data
 * Anonymous API: 20 requests/minute limit
 */

const PeeringDBToolInputSchema = z.object({
    asn: z.number(), // ASN number from identity tool
    options: z.object({}).optional(),
});

export async function peeringdbTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { asn } = PeeringDBToolInputSchema.parse(input);

    logger.info('Running PeeringDB tool', { asn });

    // Check cache
    const cacheKey = generateCacheKey('peeringdb', 'v1', `asn:${asn}`);
    const cached = await getCached<EvidenceCard>(env.KV, cacheKey);

    if (cached) {
        logger.info('PeeringDB result from cache', { asn, cacheKey });
        return {
            success: true,
            requiresConfirmation: false,
            evidence: cached,
            metadata: { duration: 0, cached: true },
        };
    }

    // Apply rate limiting (20/min)
    const allowed = await RateLimiters.peeringdb.consume();
    if (!allowed) {
        logger.warn('PeeringDB rate limit exceeded');
        return {
            success: false,
            requiresConfirmation: false,
            error: 'PeeringDB rate limit exceeded (20/min for anonymous access).',
        };
    }

    const startTime = Date.now();

    try {
        // Query PeeringDB API for network info
        const apiUrl = `https://www.peeringdb.com/api/net?asn=${asn}`;

        const response = await fetch(apiUrl, {
            headers: {
                'User-Agent': 'TracePilot-NetworkAgent/1.0',
            },
            signal: AbortSignal.timeout(10000),
        });

        if (!response.ok) {
            logger.warn('PeeringDB API request failed', { asn, status: response.status });
            return {
                success: true,
                requiresConfirmation: false,
                evidence: createPartialEvidence(asn, 'PeeringDB query failed'),
                metadata: { duration: Date.now() - startTime, cached: false },
            };
        }

        const data: any = await response.json();

        // Shape-only logging
        logger.info('PeeringDB response shape', {
            resultCount: data.data?.length || 0,
            hasData: !!data.data,
        });

        // Extract relevant fields
        const payload: any = {
            asn,
            found: data.data && data.data.length > 0,
        };

        if (data.data && data.data.length > 0) {
            const network = data.data[0];

            payload.name = network.name;
            payload.website = network.website;
            payload.policyGeneral = network.policy_general; // e.g., "Open", "Selective", "Restrictive"
            payload.policyRatio = network.policy_ratio; // Traffic ratio policy

            // Peering presence
            if (network.netixlan_set) {
                payload.ixpCount = network.netixlan_set.length;
            }

            if (network.netfac_set) {
                payload.facilityCount = network.netfac_set.length;
            }

            payload.info_type = network.info_type; // Content, NSP, Cable, etc.
        }

        const evidence: EvidenceCard = {
            id: `peeringdb-${Date.now()}`,
            observer: 'external-provider',
            type: 'identity', // Fold into identity type
            title: `PeeringDB Network Info for AS${asn}`,
            sources: [
                {
                    provider: 'PeeringDB',
                    endpoint: apiUrl,
                    queriedAt: new Date().toISOString(),
                },
            ],
            timestamp: new Date().toISOString(),
            payload: {
                asn: { number: asn },
                // Add peeringdb namespace
                peeringdb: payload,
            },
            confidence: payload.found ? 'med' : 'low',
            notes:
                'PeeringDB shows network interconnection data. Presence in many IXPs suggests a well-connected network, but does not prove reachability.',
        };

        // Cache result
        await setCached(env.KV, cacheKey, evidence, CacheTTL.PEERINGDB);

        return {
            success: true,
            requiresConfirmation: false,
            evidence,
            metadata: { duration: Date.now() - startTime, cached: false },
        };
    } catch (error) {
        logger.error('PeeringDB tool error', { asn, error: String(error) });

        return {
            success: false,
            requiresConfirmation: false,
            error: `PeeringDB error: ${error}`,
        };
    }
}

/**
 * Create partial evidence when PeeringDB unavailable
 */
function createPartialEvidence(asn: number, note: string): EvidenceCard {
    return {
        id: `peeringdb-${Date.now()}`,
        observer: 'external-provider',
        type: 'identity',
        title: `PeeringDB Network Info for AS${asn}`,
        sources: [
            {
                provider: 'PeeringDB',
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload: {
            asn: { number: asn },
            peeringdb: {
                asn,
                available: false,
                note,
            },
        },
        confidence: 'low',
        notes: 'PeeringDB data could not be retrieved.',
    };
}
