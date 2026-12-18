import {userAgent} from '../version.js';
import { isRedirect, targetURL } from '@tracepilot/shared';
import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, EvidenceCard, HTTPPayload } from '@tracepilot/shared';
import { CONFIG } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { resolveDomainSafe, isPrivateIP } from '../security/ssrf.js';
import { z } from 'zod';

/**
 * HTTP probe tool: Safe HTTP request with SSRF protection
 */

const HTTPProbeInputSchema = z.object({
    target: z.string(),
    options: z.object({}).optional(),
});

export async function httpProbeTool(input: ToolInput, _env: Env, logger: Logger): Promise<ToolOutput> {
    const { target } = HTTPProbeInputSchema.parse(input);

    logger.info('Running HTTP probe tool', { target });

    // Parse target URL
    let url: URL;
    try {
        // If target doesn't start with protocol, assume https
        url = targetURL(target);
    } catch (error) {
        return {
            success: false,
            requiresConfirmation: false,
            error: `Invalid URL: ${target}`,
        };
    }

    // Validate URL scheme
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return {
            success: false,
            requiresConfirmation: false,
            error: 'Only HTTP and HTTPS protocols are allowed',
        };
    }

    // Resolve hostname via DoH and check for private IPs
    const hostname = url.hostname;

    // If hostname is already an IP, check it directly
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) {
        if (isPrivateIP(hostname)) {
            return {
                success: false,
                requiresConfirmation: false,
                error: 'Target resolves to private IP (blocked by SSRF protection)',
            };
        }
    } else {
        // Resolve domain via DoH
        const resolved = await resolveDomainSafe(hostname);
        if (resolved.error) {
            return {success:true, requiresConfirmation:false, evidence:{
                id:'http-'+Date.now(), type:'http', observer:'cloudflare-worker', title:'HTTP probe for '+hostname,
                timestamp:new Date().toISOString(), sources:[{provider:'Cloudflare Worker',queriedAt:new Date().toISOString()}],
                confidence:'low', payload:{url:url.href,status:null,errorCode:'DNS',error:resolved.error}
            }};
        }
        logger.info('Resolved domain', { hostname, ip: resolved.ip });
    }

    // Make HTTP request with safety limits
    const startTime = Date.now();
    let response: Response;

    try {
        response = await fetch(url.toString(), {
            method: 'GET',
            redirect: 'manual', // Don't follow redirects automatically
            signal: AbortSignal.timeout(CONFIG.TIMEOUT.HTTP_PROBE),
            headers: {
                'User-Agent': userAgent,
            },
        });
    } catch (error) {
        const duration = Date.now() - startTime;
        logger.warn('HTTP probe failed', { target, error: String(error), duration });

        return {
            success: true, // Not a tool failure, just network unreachable
            requiresConfirmation: false,
            evidence: {
                id: `http-${Date.now()}`,
                observer: 'cloudflare-worker',
                type: 'http',
                title: `HTTP Probe for ${target}`,
                sources: [
                    {
                        provider: 'Direct HTTP Request',
                        endpoint: url.toString(),
                        queriedAt: new Date().toISOString(),
                    },
                ],
                timestamp: new Date().toISOString(),
                payload: {
                    url: url.toString(),
                    status: null, error: String(error), errorCode: error instanceof Error ? error.name : 'NetworkError',
                    timing: { total: duration },
                },
                confidence: 'low',
                notes: `Connection failed: ${error}`,
            },
            metadata: { duration, cached: false },
        };
    }

    const duration = Date.now() - startTime;

    // The probe measures time to headers. Release the unused body immediately.
    void response.body?.cancel().catch(() => {});

    // Redact sensitive headers
    const safeHeaders: Record<string, string> = {};
    const allowedHeaders = ['server', 'content-type', 'cache-control', 'content-length', 'location', 'retry-after'];

    for (const header of allowedHeaders) {
        const value = response.headers.get(header);
        if (value) {
            safeHeaders[header] = value;
        }
    }

    // Build payload
    const payload: HTTPPayload = {
        url: url.toString(),
        status: response.status,
        statusText: response.statusText,
        headers: safeHeaders,
        timing: {
            total: duration,
        },
    };

    // Handle redirects and detect potential blocks
    if (isRedirect(response.status, safeHeaders.location)) {
        const location = response.headers.get('Location');
        if (location) {
            payload.redirectChain = [location];

            // Bot-block detection
            if (location.includes('/sorry/') || location.includes('/captcha/') || location.includes('challenges.cloudflare.com')) {
                payload.potentialBlock = true;
                payload.blockReason = 'bot_protection';
                logger.info('Potential bot-block detected via redirect', { location });
            }
        }
    }

    // Status-based block detection
    if (response.status === 403 || response.status === 429) {
        payload.potentialBlock = true;
        payload.blockReason = response.status === 403 ? 'forbidden' : 'rate_limited';
        logger.info('Potential bot-block detected via status', { status: response.status });
    }

    const evidence: EvidenceCard = {
        id: `http-${Date.now()}`,
        observer: 'cloudflare-worker',
        type: 'http',
        title: `HTTP Probe for ${target}`,
        sources: [
            {
                provider: 'Direct HTTP Request',
                endpoint: url.toString(),
                queriedAt: new Date().toISOString(),
            },
        ],
        timestamp: new Date().toISOString(),
        payload,
        confidence: response.ok ? 'high' : 'med',
        notes: response.ok ? undefined : `HTTP ${response.status}: ${response.statusText}`,
    };

    return {
        success: true,
        requiresConfirmation: false,
        evidence,
        metadata: { duration: payload.timing!.total, cached: false },
    };
}
