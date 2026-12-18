import { targetURL } from '@tracepilot/shared';
import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard, DNSPayload } from '@tracepilot/shared';
import { CONFIG, DIAGNOSTICS, normalizeDNSResponses } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';

/**
 * DNS DoH tool: Query Cloudflare and Google DoH, compare results
 */

const DNSToolInputSchema = z.object({
    target: z.string(),
    options: z
        .object({
            recordTypes: z.array(z.string()).optional().default([...DIAGNOSTICS.families]),
        })
        .optional(),
});

async function queryDoH(
    provider: 'cloudflare' | 'google',
    domain: string,
    type: string,
    logger: Logger
): Promise<any> {
    const endpoints = DIAGNOSTICS.resolvers;
    const url = `${endpoints[provider]}?name=${encodeURIComponent(domain)}&type=${type}`;

    try {
        const response = await fetch(url, {
            headers: { Accept: 'application/dns-json' },
            signal: AbortSignal.timeout(CONFIG.TIMEOUT.DNS_DOH),
        });

        if (!response.ok) {
            logger.warn(`DoH query failed for ${provider}`, { provider, domain, type, status: response.status });
            throw new Error('Resolver HTTP '+response.status);
        }

        return await response.json();
    } catch (error) {
        logger.warn(`DoH query error for ${provider}`, { provider, domain, type, error: String(error) });
        throw error;
    }
}

export async function dnsDohTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { target, options } = DNSToolInputSchema.parse(input);
    const recordTypes = options?.recordTypes || DIAGNOSTICS.families;

    logger.info('Running DNS DoH tool', { target, recordTypes });

    const host = targetURL(target).hostname;
    // Check cache
    const cacheKey = `dns:v3:${host}:${recordTypes.join(',')}`;
    const cached = await env.KV.get(cacheKey);

    if (cached) {
        logger.info('DNS result from cache', { target });
        return {
            success: true,
            requiresConfirmation: false,
            evidence: JSON.parse(cached),
            metadata: { duration: 0, cached: true },
        };
    }

    // Query both providers for all record types
    const start = Date.now();
    const replies = await Promise.all(recordTypes.flatMap(recordType =>
        (Object.keys(DIAGNOSTICS.resolvers) as Array<keyof typeof DIAGNOSTICS.resolvers>).map(async resolver => {
            const began = Date.now();
            try {
                const response = await queryDoH(resolver, host, recordType, logger);
                return {resolver,recordType,response,latencyMs:Date.now()-began};
            } catch (error) {
                return {resolver,recordType,error:String(error),latencyMs:Date.now()-began};
            }
        })
    ));
    const payload: DNSPayload = normalizeDNSResponses(replies, host);

    const evidence: EvidenceCard = {
        id: `dns-${Date.now()}`,
        observer: 'cloudflare-worker',
        type: 'dns',
        title: `DNS Resolution for ${host}`,
        sources: [
            {
                provider: 'Cloudflare DoH',
                endpoint: DIAGNOSTICS.resolvers.cloudflare,
                queriedAt: new Date().toISOString(),
            },
            {
                provider: 'Google DoH',
                endpoint: DIAGNOSTICS.resolvers.google,
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload,
        confidence: payload.anomalies && payload.anomalies.length > 0 ? 'low' : 'high',
        notes: payload.anomalies?.join('; '),
    };

    // Cache result
    await env.KV.put(cacheKey, JSON.stringify(evidence), {
        expirationTtl: CONFIG.CACHE_TTL.DNS,
    });

    return {
        success: true,
        requiresConfirmation: false,
        evidence,
        metadata: { duration: Date.now() - start, cached: false },
    };
}
