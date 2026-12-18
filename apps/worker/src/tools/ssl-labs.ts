import {userAgent} from '../version.js';
import { targetURL } from '@tracepilot/shared';
import type { Env } from '../env.js';
import type { Logger } from '../middleware/logging.js';
import type { ToolHandler } from './registry.js';
import type { TLSPayload, EvidenceCard } from '@tracepilot/shared';
import { boundedFetch, isTransientError, isTransientStatus } from '../utils/boundedFetch.js';

/**
 * SSL Labs TLS Analyzer (async polling)
 * API docs: https://github.com/ssllabs/ssllabs-scan/blob/master/ssllabs-api-docs-v3.md
 * 
 * Uses HOST-BASED tracking (SSL Labs uses host as job identifier)
 * Bounded polling: max 20 attempts, 5-minute window
 * One status check per GET /api/run/:id request
 */

export const sslLabsTool: ToolHandler = async (input, _env, logger) => {
    const host = extractHost(input.target);

    if (!host) {
        return {
            success: false,
            requiresConfirmation: false,
            error: 'Invalid target for TLS analysis (must be domain or HTTPS URL)',
        };
    }

    logger.info('SSL Labs tool invoked', { host });

    // This tool requires confirmation
    return {
        success: false,
        requiresConfirmation: true,
        error: `TLS deep analysis requires confirmation. This will query SSL Labs API and may take 2-5 minutes.`,
        metadata: {
            duration: 0,
            cached: false,
            estimatedCost: 'Free (SSL Labs public API)',
            host, // Return host for job tracking
        },
    };
};

/**
 * Start SSL Labs analysis
 * Returns host (used as job identifier)
 * Per v6: does NOT throw on transient errors - returns job placeholder for retry
 */
export async function startSSLLabsJob(host: string, _env: Env, logger: Logger): Promise<{ host: string; transientFailed?: boolean }> {
    const apiUrl = `https://api.ssllabs.com/api/v3/analyze?host=${encodeURIComponent(host)}&startNew=on&all=done`;

    try {
        const response = await boundedFetch(apiUrl, {
            headers: { 'User-Agent': userAgent },
        }, 15000); // 15s timeout

        // Check for transient HTTP errors - do NOT throw, return placeholder for retry
        if (isTransientStatus(response.status)) {
            logger.warn('SSL Labs start hit transient error, returning placeholder for retry', {
                host,
                status: response.status
            });
            return { host, transientFailed: true }; // Let polling retry
        }

        if (!response.ok) {
            // Non-transient error (e.g., 400, 401, 403) - this is a hard failure
            throw new Error(`SSL Labs API error: ${response.status}`);
        }

        const data = await response.json() as any;
        logger.info('SSL Labs job started', { host, status: data.status });

        return { host }; // Return host, not fabricated jobId
    } catch (error) {
        // Check if this is a transient error (timeout/network)
        if (isTransientError(error)) {
            logger.warn('SSL Labs start hit transient error, returning placeholder for retry', {
                host,
                error: String(error)
            });
            return { host, transientFailed: true }; // Let polling retry
        }

        // Non-transient error - still throw
        logger.error('Failed to start SSL Labs job', { host, error: String(error) });
        throw error;
    }
}

/**
 * Check SSL Labs status by host
 */
export async function checkSSLLabsStatus(
    host: string,
    _env: Env,
    logger: Logger
): Promise<{ status: string; evidence?: EvidenceCard }> {
    const apiUrl = `https://api.ssllabs.com/api/v3/analyze?host=${encodeURIComponent(host)}&all=done`;

    try {
        const response = await boundedFetch(apiUrl, {
            headers: { 'User-Agent': userAgent },
        }, 10000); // 10s timeout

        // Handle transient failures as pending (will retry)
        if (isTransientStatus(response.status)) {
            logger.warn(`SSL Labs transient error (HTTP ${response.status}), will retry`, { host });
            return {
                status: 'pending', // Keep pending, don't fail
                evidence: undefined
            };
        }

        if (!response.ok) {
            logger.error('SSL Labs status check failed', { host, status: response.status });
            return { status: 'failed' };
        }

        const data = await response.json() as any;

        logger.info('SSL Labs status check', { host, apiStatus: data.status });

        if (data.status === 'READY' || data.status === 'ERROR') {
            // Job completed - normalize to evidence card
            const endpoint = data.endpoints?.[0];
            const details = endpoint?.details;

            const payload: TLSPayload = {
                host,
                protocols: details?.protocols?.map((p: any) => `${p.name} ${p.version}`) || [],
                cipherSuites: details?.suites?.list?.slice(0, 5).map((s: any) => s.name) || [],
                grade: endpoint?.grade,
                weaknesses: [],
                certExpiry: details?.cert?.notAfter
                    ? new Date(details.cert.notAfter).toISOString()
                    : undefined,
            };

            const evidence: EvidenceCard = {
                id: `tls_${Date.now()}`,
                observer: 'external-provider',
                type: 'tls',
                title: `TLS Analysis for ${host}`,
                sources: [{
                    provider: 'SSL Labs',
                    endpoint: 'https://api.ssllabs.com/api/v3/analyze',
                    queriedAt: new Date().toISOString(),
                }],
                timestamp: new Date().toISOString(),
                payload,
                confidence: 'high',
            };

            return {
                status: 'completed',
                evidence,
            };
        }

        // Still in progress
        return {
            status: data.status === 'IN_PROGRESS' || data.status === 'DNS' ? 'in_progress' : 'pending',
        };
    } catch (error) {
        // Check if transient error (timeout/network)
        if (isTransientError(error)) {
            logger.warn('SSL Labs transient error, will retry', { host, error: String(error) });
            return { status: 'pending' }; // Keep pending for retry
        }

        logger.error('SSL Labs status check exception', { host, error: String(error) });
        return { status: 'failed' };
    }
}

/**
 * Extract hostname from target (domain or URL)
 */
function extractHost(target: string): string | null {
    try {
        const url = targetURL(target);
        return url.hostname;
    } catch {
        // Try as raw domain
        if (/^[a-z0-9][\w\-\.]+[a-z0-9]$/i.test(target)) {
            return target;
        }
        return null;
    }
}
