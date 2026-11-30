import type { Env } from '../env.js';
import type { Logger } from '../middleware/logging.js';
import type { ToolHandler } from './registry.js';
import type { RoutingPayload, EvidenceCard } from '@tracepilot/shared';
import { boundedFetch, isTransientError, isTransientStatus } from '../utils/boundedFetch.js';

/**
 * RIPE Atlas distributed measurements
 * API docs: https://atlas.ripe.net/docs/apis/
 * 
 * Only enabled if RIPE_ATLAS_KEY present (graceful degradation)
 * Regional presets to limit probe count and cost
 * Uses measurementId-based tracking (returned by Atlas API)
 * Bounded polling: max 20 attempts, 5-minute window
 */

const REGION_PRESETS = {
    'global-lite': { probes: 10, cost: 10 },
    'regional': { probes: 50, cost: 50 },
    'global': { probes: 100, cost: 100 },
};

export const ripeAtlasTool: ToolHandler = async (input, env, logger) => {
    // Graceful degradation if key missing
    if (!env.RIPE_ATLAS_KEY) {
        return {
            success: false,
            requiresConfirmation: false,
            error: 'RIPE Atlas not configured. Set RIPE_ATLAS_KEY secret to enable distributed measurements.',
        };
    }

    const region = input.options?.region || 'global-lite';
    const preset = REGION_PRESETS[region as keyof typeof REGION_PRESETS] || REGION_PRESETS['global-lite'];

    logger.info('RIPE Atlas tool invoked', { target: input.target, region, probes: preset.probes });

    // Requires confirmation with cost estimate
    return {
        success: false,
        requiresConfirmation: true,
        error: `Distributed routing analysis requires confirmation. This will use ${preset.probes} probes (estimated ${preset.cost} credits).`,
        metadata: {
            duration: 0,
            cached: false,
            estimatedCost: `${preset.probes} probes = ${preset.cost} credits (~$${(preset.cost / 100).toFixed(2)})`,
            region,
        },
    };
};

/**
 * Start RIPE Atlas measurement
 * Returns actual measurementId from API
 * 
 * CRITICAL: probes MUST be at top level, NOT inside definitions
 * See: https://atlas.ripe.net/docs/apis/rest-api-manual/
 * 
 * Per v6:
 * - Checks credits preflight first
 * - Does NOT throw on transient errors - returns transientFailed flag
 */
export async function startAtlasMeasurement(
    target: string,
    region: string,
    env: Env,
    logger: Logger
): Promise<{ measurementId?: string; transientFailed?: boolean; skipReason?: string; creditsInfo?: { current: number; estimated: number } }> {
    if (!env.RIPE_ATLAS_KEY) {
        throw new Error('RIPE_ATLAS_KEY not configured');
    }

    const preset = REGION_PRESETS[region as keyof typeof REGION_PRESETS] || REGION_PRESETS['global-lite'];

    // Credits preflight check
    try {
        const creditsUrl = 'https://atlas.ripe.net/api/v2/credits/';
        const creditsResponse = await boundedFetch(creditsUrl, {
            headers: {
                'Authorization': `Key ${env.RIPE_ATLAS_KEY}`,
            },
        }, 10000); // 10s timeout

        if (creditsResponse.ok) {
            const creditsData = await creditsResponse.json() as any;
            const currentCredits = creditsData.current_balance ?? creditsData.current ?? 0;
            const estimatedCost = preset.cost;

            logger.info('RIPE Atlas credits check', { currentCredits, estimatedCost });

            // If credits are negative or insufficient, skip with explanation
            if (currentCredits < 0 || currentCredits < estimatedCost) {
                const skipReason = currentCredits < 0
                    ? `RIPE Atlas account has negative credits (${currentCredits}). Please add credits or host a probe.`
                    : `Insufficient RIPE Atlas credits (${currentCredits} < ${estimatedCost} needed). Reduce probe count or add credits.`;

                logger.warn('RIPE Atlas skipped due to insufficient credits', { currentCredits, estimatedCost });
                return {
                    skipReason,
                    creditsInfo: { current: currentCredits, estimated: estimatedCost }
                };
            }
        }
        // If credits check fails, proceed anyway (non-blocking preflight)
    } catch (creditError) {
        logger.warn('RIPE Atlas credits check failed, proceeding anyway', { error: String(creditError) });
    }

    const apiUrl = 'https://atlas.ripe.net/api/v2/measurements/';

    // FIXED: probes at top level, NOT nested in definitions
    const body = {
        definitions: [{
            target,
            description: `TracePilot measurement for ${target}`,
            type: 'ping',
            af: 4,
            is_oneoff: true,
            resolve_on_probe: true,
            packets: 3,
        }],
        probes: [{
            requested: preset.probes,
            type: 'area',
            value: 'WW', // Worldwide
        }],
    };

    try {
        const response = await boundedFetch(apiUrl, {
            method: 'POST',
            headers: {
                'Authorization': `Key ${env.RIPE_ATLAS_KEY}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
        }, 15000); // 15s timeout

        // Handle transient errors - do NOT throw, return transientFailed for retry
        if (isTransientStatus(response.status)) {
            logger.warn('RIPE Atlas start hit transient error, returning for retry', {
                target,
                status: response.status
            });
            return { transientFailed: true };
        }

        if (!response.ok) {
            // Extract error details from response JSON
            let errorDetail = `HTTP ${response.status}`;
            try {
                const errorText = await response.text();
                try {
                    const errorData = JSON.parse(errorText);
                    errorDetail = errorData.error?.message ||
                        errorData.detail ||
                        errorData.message ||
                        (errorData.errors ? JSON.stringify(errorData.errors).slice(0, 200) : null) ||
                        errorDetail;
                } catch {
                    errorDetail = errorText.slice(0, 200) || errorDetail;
                }
            } catch {
                // Ignore read errors
            }
            throw new Error(`RIPE Atlas API error: ${errorDetail}`);
        }

        const data = await response.json() as any;
        const measurementId = String(data.measurements[0]);

        logger.info('RIPE Atlas measurement started', { target, measurementId, probes: preset.probes });

        return { measurementId }; // Return actual measurement ID
    } catch (error) {
        // Handle transient errors (timeout/network) - do NOT throw
        if (isTransientError(error)) {
            logger.warn('RIPE Atlas start hit transient error, returning for retry', {
                target,
                error: String(error)
            });
            return { transientFailed: true };
        }

        // Non-transient error - still throw
        logger.error('Failed to start RIPE Atlas measurement', { target, error: String(error) });
        throw error;
    }
}

/**
 * Check RIPE Atlas measurement status by measurementId
 */
export async function checkAtlasStatus(
    measurementId: string,
    env: Env,
    logger: Logger
): Promise<{ status: string; evidence?: EvidenceCard }> {
    if (!env.RIPE_ATLAS_KEY) {
        return { status: 'failed' };
    }

    const apiUrl = `https://atlas.ripe.net/api/v2/measurements/${measurementId}/results/`;

    try {
        const response = await boundedFetch(apiUrl, {
            headers: {
                'Authorization': `Key ${env.RIPE_ATLAS_KEY}`,
            },
        }, 10000); // 10s timeout

        // Handle transient HTTP errors (retry)
        if (isTransientStatus(response.status)) {
            logger.warn(`RIPE Atlas transient error (HTTP ${response.status}), will retry`, { measurementId });
            return { status: 'pending' }; // Keep pending, don't fail
        }

        if (!response.ok) {
            // Permanent failure (400/401/403/404)
            logger.error('RIPE Atlas status check failed permanently', { measurementId, status: response.status });
            return { status: 'failed' };
        }

        const results = await response.json() as any[];

        // Check if enough results available (need at least 5 for meaningful stats)
        if (!results || results.length < 5) {
            logger.info('RIPE Atlas waiting for results', { measurementId, resultCount: results?.length || 0 });
            return { status: 'in_progress' };
        }

        // Normalize results
        const latencies = results
            .map((r: any) => r.avg)
            .filter((avg: number) => avg !== undefined && !isNaN(avg));

        if (latencies.length === 0) {
            logger.warn('RIPE Atlas no valid latencies', { measurementId });
            return { status: 'failed' };
        }

        const payload: RoutingPayload = {
            target: results[0]?.dst_addr || 'unknown',
            measurementId,
            probeCount: results.length,
            region: 'global',
            latency: {
                min: Math.min(...latencies),
                avg: latencies.reduce((a: number, b: number) => a + b, 0) / latencies.length,
                max: Math.max(...latencies),
            },
            packetLoss: results.filter((r: any) => r.rcvd === 0).length / results.length,
            pathDiversity: undefined, // Could calculate AS path diversity if needed
        };

        const evidence: EvidenceCard = {
            id: `routing_${Date.now()}`,
            observer: 'external-provider',
            type: 'routing',
            title: `Distributed Routing Analysis`,
            sources: [{
                provider: 'RIPE Atlas',
                endpoint: apiUrl,
                queriedAt: new Date().toISOString(),
            }],
            timestamp: new Date().toISOString(),
            payload,
            confidence: 'high',
        };

        logger.info('RIPE Atlas measurement completed', { measurementId, probeCount: results.length });

        return {
            status: 'completed',
            evidence,
        };
    } catch (error) {
        // Handle transient errors (timeout/network)
        if (isTransientError(error)) {
            logger.warn('RIPE Atlas transient error, will retry', { measurementId, error: String(error) });
            return { status: 'pending' }; // Keep pending for retry
        }

        logger.error('RIPE Atlas status check exception', { measurementId, error: String(error) });
        return { status: 'failed' };
    }
}
