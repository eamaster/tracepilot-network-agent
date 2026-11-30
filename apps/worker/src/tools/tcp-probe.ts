import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { z } from 'zod';
import { generateCacheKey, getCached, setCached, CacheTTL } from '../utils/cache.js';
import { connect } from 'cloudflare:sockets';

/**
 * TCP Probe tool: Test raw TCP connectivity to ports 80/443
 * Uses Cloudflare Workers connect() API
 * Useful when HTTP is blocked but TCP is reachable (or vice versa)
 */

const TCPProbeToolInputSchema = z.object({
    target: z.string(),
    ports: z.array(z.number()).optional().default([80, 443]),
    options: z.object({}).optional(),
});

export async function tcpProbeTool(input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
    const { target, ports } = TCPProbeToolInputSchema.parse(input);

    logger.info('Running TCP probe tool', { target, ports });

    // Extract hostname
    let hostname = target;
    try {
        const url = new URL(target.startsWith('http') ? target : `https://${target}`);
        hostname = url.hostname;
    } catch {
        // Use as-is
    }

    // SSRF protection: Don't probe private IPs
    if (isPrivateIP(hostname)) {
        logger.warn('TCP probe blocked: private IP', { hostname });
        return {
            success: false,
            requiresConfirmation: false,
            error: 'TCP probe not allowed for private/internal IPs',
        };
    }

    // Check cache
    const cacheKey = generateCacheKey('tcp', 'v1', `${hostname}:${ports.join(',')}`);
    const cached = await getCached<EvidenceCard>(env.KV, cacheKey);

    if (cached) {
        logger.info('TCP probe result from cache', { hostname, cacheKey });
        return {
            success: true,
            requiresConfirmation: false,
            evidence: cached,
            metadata: { duration: 0, cached: true },
        };
    }

    const startTime = Date.now();
    const results: any[] = [];

    // Test each port
    for (const port of ports) {
        const portStartTime = Date.now();
        let success = false;
        let error: string | undefined;

        try {
            // Use Workers connect() API
            const socket = connect({
                hostname,
                port,
            });

            // Just test connection, then close
            const writer = socket.writable.getWriter();
            await writer.close();
            const reader = socket.readable.getReader();
            await reader.cancel();

            success = true;
        } catch (err) {
            error = String(err);
        }

        results.push({
            port,
            success,
            latency: Date.now() - portStartTime,
            error,
        });
    }

    // Fold into HTTP evidence type (Option A)
    const evidence: EvidenceCard = {
        id: `tcp-probe-${Date.now()}`,
        observer: 'cloudflare-worker',
        type: 'http', // Fold into http type
        title: `TCP Connectivity Test for ${hostname}`,
        sources: [
            {
                provider: 'Cloudflare Workers TCP',
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload: {
            url: `tcp://${hostname}`,
            // Add tcpProbe results
            tcpProbe: {
                hostname,
                ports: results,
                summary: {
                    totalPorts: results.length,
                    successfulPorts: results.filter((r) => r.success).length,
                },
            },
        },
        confidence: results.some((r) => r.success) ? 'med' : 'low',
        notes: 'TCP connectivity test measures raw network reachability, not application-level availability.',
    };

    // Cache result
    await setCached(env.KV, cacheKey, evidence, CacheTTL.TCP_PROBE);

    return {
        success: true,
        requiresConfirmation: false,
        evidence,
        metadata: { duration: Date.now() - startTime, cached: false },
    };
}

/**
 * Check if hostname is a private IP
 */
function isPrivateIP(hostname: string): boolean {
    // Match private IP ranges
    const privateRanges = [
        /^10\./,
        /^172\.(1[6-9]|2\d|3[01])\./,
        /^192\.168\./,
        /^127\./,
        /^169\.254\./,
        /^::1$/,
        /^fe80:/,
        /^fc00:/,
        /^fd00:/,
    ];

    return privateRanges.some((regex) => regex.test(hostname));
}
