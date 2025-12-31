import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard, DNSPayload } from '@tracepilot/shared';
import { CONFIG, normalizeDNSResponses } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';

/**
 * DNS DoH tool: Query Cloudflare and Google DoH, compare results
 */

const DNSToolInputSchema = z.object({
    target: z.string(),
    options: z
        .object({
            recordTypes: z.array(z.string()).optional().default(['A', 'AAAA']),
        })
        .optional(),
});

async function queryDoH(
    provider: 'cloudflare' | 'google',
    domain: string,
    type: string,
    logger: Logger
): Promise<any> {
    const endpoints = {
        cloudflare: 'https://cloudflare-dns.com/dns-query',
        google: 'https://dns.google/resolve',
    };

    const url = `${endpoints[provider]}?name=${encodeURIComponent(domain)}&type=${type}`;

    try {
        const response = await fetch(url, {
            headers: { Accept: 'application/dns-json' },
            signal: AbortSignal.timeout(CONFIG.TIMEOUT.DNS_DOH),
        });

        if (!response.ok) {
            logger.warn(`DoH query failed for ${provider}`, { provider, domain, type, status: response.status });
            return null;
        }

        return await response.json();
    } catch (error) {
        logger.warn(`DoH query error for ${provider}`, { provider, domain, type, error: String(error) });
        return null;
    }
}

export async function dnsDohTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { target, options } = DNSToolInputSchema.parse(input);
    const recordTypes = options?.recordTypes || ['A', 'AAAA'];

    logger.info('Running DNS DoH tool', { target, recordTypes });

    // Check cache
    const cacheKey = `dns:${target}:${recordTypes.join(',')}`;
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
    const cfResults: any[] = [];
    const googleResults: any[] = [];

    for (const type of recordTypes) {
        const [cf, google] = await Promise.all([
            queryDoH('cloudflare', target, type, logger),
            queryDoH('google', target, type, logger),
        ]);

        if (cf) cfResults.push(cf);
        if (google) googleResults.push(google);
    }

    // Merge results (use first successful response from each provider)
    const cfResponse = cfResults.find((r) => r.Status === 0) || cfResults[0] || null;
    const googleResponse = googleResults.find((r) => r.Status === 0) || googleResults[0] || null;

    // Normalize
    const payload: DNSPayload = normalizeDNSResponses(cfResponse, googleResponse, target);

    const evidence: EvidenceCard = {
        id: `dns-${Date.now()}`,
        type: 'dns',
        title: `DNS Resolution for ${target}`,
        sources: [
            {
                provider: 'Cloudflare DoH',
                endpoint: 'https://cloudflare-dns.com/dns-query',
                queriedAt: new Date().toISOString(),
            },
            {
                provider: 'Google DoH',
                endpoint: 'https://dns.google/resolve',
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
        metadata: { duration: Date.now() - new Date(evidence.timestamp).getTime(), cached: false },
    };
}
