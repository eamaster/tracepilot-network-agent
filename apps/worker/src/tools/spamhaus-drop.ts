import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';
import {
    generateCacheKey,
    getCached,
    setCached,
    CacheTTL,
    getDatasetFetchTime,
    setDatasetFetchTime,
} from '../utils/cache.js';

/**
 * Spamhaus DROP tool: Check if IP appears in DROP (Don't Route Or Peer) list
 * Fair-use: Fetch dataset max once per hour, cache locally
 */

export const SpamhausDROPToolInputSchema = z.object({
    target: z.string().refine(isValidIP, {
        message: "Spamhaus DROP requires an IP address"
    }),
    options: z.object({}).optional(),
});

const DROP_DATASET_KEY = 'spamhaus:drop:dataset';
const DROP_FETCH_INTERVAL = 60 * 60 * 1000; // 1 hour in milliseconds

export async function spamhausDropTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { target } = SpamhausDROPToolInputSchema.parse(input);

    logger.info('Running Spamhaus DROP tool', { target });

    // Extract IP
    let ip = target;
    try {
        const url = new URL(target.startsWith('http') ? target : `https://${target}`);
        ip = url.hostname;
    } catch {
        // Use as-is
    }

    // Validate it's an IP
    if (!isValidIP(ip)) {
        logger.warn('Spamhaus DROP: target is not an IP', { target: ip });
        return {
            success: false,
            requiresConfirmation: false,
            error: 'Spamhaus DROP requires an IP address',
        };
    }

    // Check if we need to fetch dataset
    const lastFetch = await getDatasetFetchTime(env.KV, DROP_DATASET_KEY);
    const now = Date.now();

    let dropList: string[] = [];

    if (!lastFetch || now - lastFetch > DROP_FETCH_INTERVAL) {
        // Fetch fresh dataset
        logger.info('Fetching Spamhaus DROP dataset', { lastFetch });

        try {
            const response = await fetch('https://www.spamhaus.org/drop/drop.txt', {
                signal: AbortSignal.timeout(10000),
            });

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const text = await response.text();

            // Parse DROP list (CIDR prefixes)
            dropList = text
                .split('\n')
                .filter((line) => line && !line.startsWith(';') && !line.startsWith('#'))
                .map((line) => line.split(';')[0].trim())
                .filter(Boolean);

            // Store dataset in KV
            await setCached(env.KV, DROP_DATASET_KEY, dropList, CacheTTL.SPAMHAUS_DATASET);
            await setDatasetFetchTime(env.KV, DROP_DATASET_KEY, CacheTTL.SPAMHAUS_DATASET);

            logger.info('Spamhaus DROP dataset fetched', { prefixCount: dropList.length });
        } catch (error) {
            logger.error('Spamhaus DROP fetch failed', { error: String(error) });

            // Try to use cached dataset if available
            const cached = await getCached<string[]>(env.KV, DROP_DATASET_KEY);
            if (cached) {
                dropList = cached;
                logger.info('Using cached Spamhaus DROP dataset', { prefixCount: dropList.length });
            } else {
                return {
                    success: false,
                    requiresConfirmation: false,
                    error: 'Spamhaus DROP dataset unavailable',
                };
            }
        }
    } else {
        // Use cached dataset
        const cached = await getCached<string[]>(env.KV, DROP_DATASET_KEY);
        if (cached) {
            dropList = cached;
            logger.info('Using cached Spamhaus DROP dataset', {
                prefixCount: dropList.length,
                age: Math.floor((now - lastFetch) / 1000 / 60),
            });
        }
    }

    // Check if IP matches any DROP prefix
    const match = dropList.find((prefix) => ipMatchesCIDR(ip, prefix));

    // Cache individual check result
    const checkKey = generateCacheKey('spamhaus', 'v1', ip);
    const result = {
        ip,
        match: !!match,
        prefix: match,
        checkedAt: new Date().toISOString(),
    };

    const evidence: EvidenceCard = {
        id: `spamhaus-${Date.now()}`,
        observer: 'external-provider',
        type: 'reputation',
        title: match ? `Spamhaus DROP Match for ${ip}` : `Spamhaus DROP Check for ${ip}`,
        sources: [
            {
                provider: 'Spamhaus',
                endpoint: 'https://www.spamhaus.org/drop/',
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload: result,
        confidence: match ? 'high' : 'med',
        notes: match
            ? 'Spamhaus DROP list contains networks that should be dropped at network edge. This is advisory guidance.'
            : 'IP not found in Spamhaus DROP list.',
    };

    await setCached(env.KV, checkKey, evidence, CacheTTL.SPAMHAUS_CHECK);

    return {
        success: true,
        requiresConfirmation: false,
        evidence,
        metadata: { duration: 0, cached: false },
    };
}

/**
 * Validate IP address format
 */
function isValidIP(ip: string): boolean {
    return /^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || ip.includes(':');
}

/**
 * Check if IP matches CIDR prefix
 * Simplified implementation for IPv4
 */
function ipMatchesCIDR(ip: string, cidr: string): boolean {
    const [prefix, bits] = cidr.split('/');
    if (!bits) return ip === prefix;

    const ipNum = ipToNumber(ip);
    const prefixNum = ipToNumber(prefix);
    const mask = ~((1 << (32 - parseInt(bits))) - 1);

    return (ipNum & mask) === (prefixNum & mask);
}

/**
 * Convert IPv4 to number
 */
function ipToNumber(ip: string): number {
    return ip.split('.').reduce((acc, octet) => (acc << 8) + parseInt(octet), 0) >>> 0;
}
