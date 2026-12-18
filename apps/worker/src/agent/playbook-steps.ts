import { targetURL } from '@tracepilot/shared';
import type { Env } from '../env.js';
import type { EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { ToolRegistry } from '../tools/registry.js';

/**
 * Shared playbook step executor
 * Shared by the basic and confirmed diagnostic flows.
 */

export interface StepContext {
    target: string; // Original target (can be URL, domain, or IP)
    host?: string; // Extracted hostname/domain
    ip?: string; // First A record IP from DNS
    asn?: number; // ASN from identity evidence
    url?: string; // Full URL if applicable
}

/**
 * Execute a single diagnostic tool step
 * - Runs tool via registry
 * - Appends evidence on success
 * - Updates context with extracted metadata (IP, ASN, etc.)
 */
export async function executeStep(
    toolName: string,
    input: any, // Flexible input - toolRegistry.execute validates via Zod
    context: StepContext,
    toolRegistry: ToolRegistry,
    env: Env,
    logger: Logger,
    evidence: EvidenceCard[],
): Promise<{ success: boolean; error?: string }> {
    try {
        const result = await toolRegistry.execute(toolName, input, env, logger);

        if (result.success && result.evidence) {
            evidence.push(result.evidence);

            // Update context by extracting metadata from evidence
            updateContextFromEvidence(result.evidence, context);

            return { success: true };
        } else {
            // Tool failed - log but don't halt playbook
            logger.warn(`Tool ${toolName} failed`, { error: result.error });
            return { success: false, error: result.error };
        }
    } catch (error) {
        logger.error(`Tool ${toolName} exception`, { error: String(error) });
        return { success: false, error: String(error) };
    }
}

/**
 * Extract metadata from evidence and update context
 * Enables downstream tools to use prerequisites (e.g., peeringdb needs ASN)
 */
export function updateContextFromEvidence(evidence: EvidenceCard, context: StepContext): void {
    const payload = evidence.payload as any;

    // Extract IP from DNS evidence
    if (evidence.type === 'dns' && payload.records) {
        const firstARecord = payload.records.find((r: any) => r.type === 'A');
        if (firstARecord?.value && !context.ip) {
            context.ip = firstARecord.value;
        }
    }

    if (evidence.type === 'identity' && payload.ip) context.ip ??= payload.ip;

    // Extract ASN from identity evidence
    if (evidence.type === 'identity' && payload.asn) {
        if (typeof payload.asn === 'object' && payload.asn.number) {
            context.asn = payload.asn.number;
        } else if (typeof payload.asn === 'number') {
            context.asn = payload.asn;
        }
    }

    // Extract host/domain if not already set
    if (!context.host && payload.domain) {
        context.host = payload.domain;
    }
}

/**
 * Extract host/domain from target (URL, domain, or IP)
 * Prefers domain over IP for host-based tools
 */
export function extractHost(target: string): string {
    try {
        // Try parsing as URL
        const url = targetURL(target);
        return url.hostname;
    } catch {
        // Return as-is if not URL (likely domain or IP)
        return target;
    }
}
