import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';
import { generateCacheKey, getCached, setCached, CacheTTL } from '../utils/cache.js';

/**
 * RDAP tool: Registration Data Access Protocol
 * Modern HTTP-based replacement for WHOIS
 * Supports domain and IP lookups via bootstrap
 */

const RDAPToolInputSchema = z.object({
    target: z.string(),
    type: z.enum(['domain', 'ip']).optional(), // Auto-detect if not specified
    options: z.object({}).optional(),
});

export async function rdapTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const parsed = RDAPToolInputSchema.parse(input);
    let { target, type } = parsed;

    logger.info('Running RDAP tool', { target, type });

    // Auto-detect type if not specified
    if (!type) {
        type = isIPAddress(target) ? 'ip' : 'domain';
    }

    // Normalize target (extract domain from URL if needed)
    let normalizedTarget = target;
    if (type === 'domain') {
        try {
            const url = new URL(target.startsWith('http') ? target : `https://${target}`);
            normalizedTarget = url.hostname;
        } catch {
            // Use as-is
        }
    }

    // Check cache
    const cacheKey = generateCacheKey('rdap', 'v1', `${type}:${normalizedTarget}`);
    const cached = await getCached<EvidenceCard>(env.KV, cacheKey);

    if (cached) {
        logger.info('RDAP result from cache', { target: normalizedTarget, type, cacheKey });
        return {
            success: true,
            requiresConfirmation: false,
            evidence: cached,
            metadata: { duration: 0, cached: true },
        };
    }

    const startTime = Date.now();

    try {
        // Use IANA bootstrap to find the correct RDAP server
        const rdapUrl = await bootstrapRDAP(normalizedTarget, type);

        if (!rdapUrl) {
            logger.warn('RDAP bootstrap failed', { target: normalizedTarget, type });
            return {
                success: true,
                requiresConfirmation: false,
                evidence: createPartialEvidence(normalizedTarget, type, 'RDAP service not found'),
                metadata: { duration: Date.now() - startTime, cached: false },
            };
        }

        const response = await fetch(rdapUrl, {
            headers: {
                'Accept': 'application/rdap+json',
            },
            signal: AbortSignal.timeout(10000),
        });

        if (!response.ok) {
            logger.warn('RDAP query failed', { target: normalizedTarget, status: response.status });
            return {
                success: true,
                requiresConfirmation: false,
                evidence: createPartialEvidence(normalizedTarget, type, 'RDAP query failed'),
                metadata: { duration: Date.now() - startTime, cached: false },
            };
        }

        const data: any = await response.json();

        // Shape-only logging
        logger.info('RDAP response shape', {
            objectClassName: data.objectClassName,
            hasStatus: !!data.status,
            hasEvents: !!data.events,
            hasEntities: !!data.entities,
        });

        // Extract relevant fields
        const rdapData: any = {
            type,
            target: normalizedTarget,
            objectClass: data.objectClassName,
        };

        // Status (e.g., "active", "clientHold", "pendingDelete")
        if (data.status && Array.isArray(data.status)) {
            rdapData.status = data.status;
        }

        // Events (registration, expiration, last changed)
        if (data.events && Array.isArray(data.events)) {
            for (const event of data.events) {
                if (event.eventAction === 'registration') {
                    rdapData.registered = event.eventDate;
                } else if (event.eventAction === 'expiration') {
                    rdapData.expires = event.eventDate;
                } else if (event.eventAction === 'last changed') {
                    rdapData.lastChanged = event.eventDate;
                }
            }
        }

        // Entities (registrar, registrant)
        if (data.entities && Array.isArray(data.entities)) {
            for (const entity of data.entities) {
                if (entity.roles && entity.roles.includes('registrar')) {
                    rdapData.registrar = entity.vcardArray?.[1]?.find((v: any) => v[0] === 'fn')?.[3];
                }
            }
        }

        // Determine if actionable (expired, hold states)
        const isActionable =
            rdapData.status?.some((s: string) =>
                ['clientHold', 'serverHold', 'redemptionPeriod', 'pendingDelete'].includes(s)
            ) || (rdapData.expires && new Date(rdapData.expires) < new Date());

        const evidence: EvidenceCard = {
            id: `rdap-${Date.now()}`,
            observer: 'external-provider',
            type: 'identity', // Fold into identity type (Option A)
            title: `RDAP Registration Context for ${normalizedTarget}`,
            sources: [
                {
                    provider: 'RDAP',
                    endpoint: rdapUrl,
                    queriedAt: new Date().toISOString(),
                },
            ],
            timestamp: new Date().toISOString(),
            payload: {
                // Keep existing identity fields if any, add rdap namespace
                rdap: rdapData,
            },
            confidence: isActionable ? 'high' : 'med',
            notes: 'RDAP provides registration and allocation context. Does not indicate site availability.',
        };

        // Cache result
        await setCached(env.KV, cacheKey, evidence, CacheTTL.RDAP);

        return {
            success: true,
            requiresConfirmation: false,
            evidence,
            metadata: { duration: Date.now() - startTime, cached: false },
        };
    } catch (error) {
        logger.error('RDAP tool error', { target: normalizedTarget, type, error: String(error) });

        return {
            success: false,
            requiresConfirmation: false,
            error: `RDAP error: ${error}`,
        };
    }
}

/**
 * Bootstrap RDAP server from IANA
 */
async function bootstrapRDAP(target: string, type: 'domain' | 'ip'): Promise<string | null> {
    try {
        if (type === 'domain') {
            // Extract TLD
            const parts = target.split('.');
            const tld = parts[parts.length - 1];

            // Query IANA bootstrap for domain
            const bootstrapUrl = `https://data.iana.org/rdap/dns.json`;
            const response = await fetch(bootstrapUrl, { signal: AbortSignal.timeout(5000) });
            const bootstrap: any = await response.json();

            // Find service for TLD
            for (const service of bootstrap.services || []) {
                const [tlds, servers] = service;
                if (tlds.includes(tld) && servers.length > 0) {
                    return `${servers[0]}domain/${target}`;
                }
            }
        } else {
            // For IP, use ARIN RDAP (most common for US/global IPs)
            // In production, should check IANA bootstrap for correct RIR
            return `https://rdap.arin.net/registry/ip/${target}`;
        }
    } catch {
        return null;
    }

    return null;
}

/**
 * Check if target is an IP address
 */
function isIPAddress(target: string): boolean {
    // Simple IPv4/IPv6 check
    return /^(\d{1,3}\.){3}\d{1,3}$/.test(target) || target.includes(':');
}

/**
 * Create partial evidence when RDAP unavailable
 */
function createPartialEvidence(target: string, type: string, note: string): EvidenceCard {
    return {
        id: `rdap-${Date.now()}`,
        observer: 'external-provider',
        type: 'identity',
        title: `RDAP Registration Context for ${target}`,
        sources: [
            {
                provider: 'RDAP',
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload: {
            rdap: {
                type,
                target,
                available: false,
                note,
            },
        },
        confidence: 'low',
        notes: 'RDAP data could not be retrieved.',
    };
}
