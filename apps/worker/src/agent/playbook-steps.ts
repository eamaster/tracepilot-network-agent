import {httpFinding,dnsFindings} from '@tracepilot/shared';
import type { Env } from '../env.js';
import type { EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { ToolRegistry } from '../tools/registry.js';

/**
 * Shared playbook step executor
 * Used by both runPlaybook() and runPlaybookStreaming() to eliminate drift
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
 * - Derives whatChecked from evidence (no hardcoded strings)
 */
export async function executeStep(
    toolName: string,
    input: any, // Flexible input - toolRegistry.execute validates via Zod
    context: StepContext,
    toolRegistry: ToolRegistry,
    env: Env,
    logger: Logger,
    evidence: EvidenceCard[],
    whatChecked: string[]
): Promise<{ success: boolean; error?: string }> {
    try {
        const result = await toolRegistry.execute(toolName, input, env, logger);

        if (result.success && result.evidence) {
            evidence.push(result.evidence);

            // Derive whatChecked from evidence or tool definition (no hardcoding)
            const checkedEntry =
                result.evidence.title ||
                toolRegistry.getDefinition(toolName)?.description ||
                toolName;

            if (!whatChecked.includes(checkedEntry)) {
                whatChecked.push(checkedEntry);
            }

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
function updateContextFromEvidence(evidence: EvidenceCard, context: StepContext): void {
    const payload = evidence.payload as any;

    // Extract IP from DNS evidence
    if (evidence.type === 'dns' && payload.records) {
        const firstARecord = payload.records.find((r: any) => r.type === 'A');
        if (firstARecord?.value && !context.ip) {
            context.ip = firstARecord.value;
        }
    }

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
 * Derive complete summary from evidence array
 * Evidence-driven approach - no hardcoded tool strings
 */
export function deriveSummaryFromEvidence(evidence: EvidenceCard[]): {
    whatChecked: string[];
    whatFound: string[];
    nextSteps: string[];
} {
    const whatChecked: string[] = [];
    const whatFound: string[] = [];
    const nextSteps: string[] = [];

    // Build whatChecked from all evidence titles
    for (const card of evidence) {
        if (card.title && !whatChecked.includes(card.title)) {
            whatChecked.push(card.title);
        }
    }

    // Parse evidence payloads to derive findings
    for (const card of evidence) {
        const payload = card.payload as any;

        // Generic error/failure detection first
        if (card.type==='comparison') { whatFound.push(payload.conclusion); continue; }
        if (card.type==='http' && !payload.tcpProbe) { whatFound.push(httpFinding(payload)); continue; }
        if (payload.error) {
            whatFound.push(`${card.title || card.type}: ${payload.error}`);
            continue;
        }

        switch (card.type) {
            case 'dns':
                whatFound.push(...dnsFindings(payload));
                if (payload.anomalies && payload.anomalies.length > 0) {
                    whatFound.push(`DNS issues: ${payload.anomalies.join(', ')}`);
                } else if (payload.records && payload.records.length > 0) {
                    whatFound.push(`DNS resolves correctly with ${payload.records.length} record(s)`);
                }
                break;

            case 'identity':
                if (payload.geo && payload.asn) {
                    const location = payload.geo.city
                        ? `${payload.geo.city}, ${payload.geo.country}`
                        : payload.geo.country || 'Unknown';
                    const asn = payload.asn.name || payload.asn.number || 'Unknown';
                    whatFound.push(`IP located in ${location}, operated by ${asn}`);
                }
                break;

            case 'http':
                if (payload.status) {
                    whatFound.push(`HTTP status: ${payload.status} (${payload.timing?.total || 0}ms)`);
                }
                break;

            case 'tls':
                if (payload.grade) {
                    whatFound.push(`TLS/SSL grade: ${payload.grade}`);
                }
                if (payload.issues && payload.issues.length > 0) {
                    whatFound.push(`TLS issues: ${payload.issues.join(', ')}`);
                }
                break;

            case 'reputation':
                if (payload.matches && payload.matches.length > 0) {
                    whatFound.push(`Reputation: ${payload.matches.length} listing(s) found`);
                }
                break;

            case 'threat':
                if (payload.malicious) {
                    whatFound.push(`Threat intelligence: Malicious URL detected`);
                }
                break;

            default:
                // Generic fallback for unknown evidence types
                // Look for common payload keys that indicate findings
                if (payload.issues && Array.isArray(payload.issues) && payload.issues.length > 0) {
                    whatFound.push(`${card.title}: ${payload.issues.length} issue(s) found`);
                } else if (payload.warnings && Array.isArray(payload.warnings) && payload.warnings.length > 0) {
                    whatFound.push(`${card.title}: ${payload.warnings.length} warning(s)`);
                } else if (payload.matches && Array.isArray(payload.matches) && payload.matches.length > 0) {
                    whatFound.push(`${card.title}: ${payload.matches.length} match(es) found`);
                } else if (payload.findings && Array.isArray(payload.findings) && payload.findings.length > 0) {
                    whatFound.push(`${card.title}: ${payload.findings.length} finding(s)`);
                } else if (payload.status && typeof payload.status === 'string') {
                    whatFound.push(`${card.title}: ${payload.status}`);
                }
                break;
        }
    }

    // Generic next steps based on findings
    if (whatFound.some((f) => f.includes('DNS issues'))) {
        nextSteps.push('Verify DNS configuration with domain registrar');
    }
    if (whatFound.some((f) => f.includes('TLS issues'))) {
        nextSteps.push('Review SSL/TLS certificate configuration');
    }
    if (whatFound.some((f) => f.includes('Malicious'))) {
        nextSteps.push('Investigate security incident and block malicious resources');
    }

    // v6: Generic fallback if nextSteps would be empty
    if (nextSteps.length === 0) {
        nextSteps.push('Review the evidence above to understand the current state');
        if (whatChecked.length > 0) {
            nextSteps.push('Run additional diagnostics if needed');
        }
    }

    // Deduplicate
    return {
        whatChecked: Array.from(new Set(whatChecked)),
        whatFound: Array.from(new Set(whatFound)),
        nextSteps: Array.from(new Set(nextSteps)),
    };
}

/**
 * Extract host/domain from target (URL, domain, or IP)
 * Prefers domain over IP for host-based tools
 */
export function extractHost(target: string): string {
    try {
        // Try parsing as URL
        const url = new URL(target.startsWith('http') ? target : `https://${target}`);
        return url.hostname;
    } catch {
        // Return as-is if not URL (likely domain or IP)
        return target;
    }
}
