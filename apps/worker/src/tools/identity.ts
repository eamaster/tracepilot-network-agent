import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard, IdentityPayload } from '@tracepilot/shared';
import { CONFIG, mergeIdentityData } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';

/**
 * Identity tool: Merge IPinfo, Team Cymru, and RIPEstat data
 */

const IdentityToolInputSchema = z.object({
    target: z.string(), // IP address
    options: z.object({}).optional(),
});

async function queryIPInfo(ip: string, token: string, logger: Logger): Promise<any> {
    try {
        const response = await fetch(`https://ipinfo.io/${ip}/json`, {
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(CONFIG.TIMEOUT.IDENTITY_API),
        });

        if (!response.ok) {
            logger.warn('IPInfo query failed', { ip, status: response.status });
            return null;
        }

        return await response.json();
    } catch (error) {
        logger.warn('IPInfo query error', { ip, error: String(error) });
        return null;
    }
}

async function queryCymru(ip: string, logger: Logger): Promise<any> {
    try {
        // Team Cymru uses DNS TXT lookup: <reversed-ip>.origin.asn.cymru.com
        const reversed = ip.split('.').reverse().join('.');
        const domain = `${reversed}.origin.asn.cymru.com`;

        // Query via Cloudflare DoH
        const response = await fetch(
            `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=TXT`,
            {
                headers: { Accept: 'application/dns-json' },
                signal: AbortSignal.timeout(CONFIG.TIMEOUT.DNS_DOH),
            }
        );

        if (!response.ok) {
            logger.warn('Cymru DoH query failed', { ip, status: response.status });
            return null;
        }

        const data: any = await response.json();

        if (data.Status !== 0 || !data.Answer || data.Answer.length === 0) {
            logger.warn('Cymru returned no data', { ip });
            return null;
        }

        // Parse TXT record: "ASN | Prefix | Country | Registry | Allocated"
        const txt = data.Answer.find((answer:{type:number}) => answer.type === 16);
        if (!txt) return null;
        const txtRecord = txt.data.replace(/"/g, '');
        const [asn, prefix, country, registry, allocated] = txtRecord.split('|').map((s: string) => s.trim());

        if (!/^\d+$/.test(asn) || !prefix) return null;
        return {
            asn: Number(asn),
            prefix,
            country,
            registry,
            allocated,
        };
    } catch (error) {
        logger.warn('Cymru query error (soft-fail)', { ip, error: String(error) });
        return null; // Soft-fail: continue without Cymru data
    }
}

async function queryRIPEStat(ip: string, logger: Logger): Promise<any> {
    try {
        const response = await fetch(`https://stat.ripe.net/data/network-info/data.json?resource=${ip}`, {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(CONFIG.TIMEOUT.IDENTITY_API),
        });

        if (!response.ok) {
            logger.warn('RIPEstat query failed', { ip, status: response.status });
            return null;
        }

        return await response.json();
    } catch (error) {
        logger.warn('RIPEstat query error', { ip, error: String(error) });
        return null;
    }
}

export async function identityTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { target } = IdentityToolInputSchema.parse(input);

    logger.info('Running Identity tool', { target });

    // Check cache
    const start = Date.now();
    const cacheKey = `identity:v2:${target}`;
    const cached = await env.KV.get(cacheKey);

    if (cached) {
        logger.info('Identity result from cache', { target });
        return {
            success: true,
            requiresConfirmation: false,
            evidence: JSON.parse(cached),
            metadata: { duration: 0, cached: true },
        };
    }

    // Query all three sources in parallel
    const [ipinfoData, cymruData, ripestatData] = await Promise.all([
        queryIPInfo(target, env.IPINFO_TOKEN, logger),
        queryCymru(target, logger),
        queryRIPEStat(target, logger),
    ]);

    // Merge data with provenance
    const payload: IdentityPayload = mergeIdentityData(ipinfoData, cymruData, ripestatData, target);

    const evidence: EvidenceCard = {
        id: `identity-${Date.now()}`,
        observer: 'external-provider',
        type: 'identity',
        title: `IP/ASN Identity for ${target}`,
        sources: [
            { provider: 'IPInfo Lite', endpoint: 'https://ipinfo.io', queriedAt: new Date().toISOString() },
            { provider: 'Team Cymru', endpoint: 'origin.asn.cymru.com', queriedAt: new Date().toISOString() },
            { provider: 'RIPEstat', endpoint: 'https://stat.ripe.net', queriedAt: new Date().toISOString() },
        ],
        timestamp: new Date().toISOString(),
        payload,
        confidence: !payload.asn?.number ? 'low' : payload.degraded ? 'med' : 'high',
        notes: payload.degraded ? 'Some network ownership data is unavailable.' : undefined,
    };

    // Cache result
    await env.KV.put(cacheKey, JSON.stringify(evidence), {
        expirationTtl: CONFIG.CACHE_TTL.IDENTITY,
    });

    return {
        success: true,
        requiresConfirmation: false,
        evidence,
        metadata: { duration: Date.now() - start, cached: false },
    };
}
