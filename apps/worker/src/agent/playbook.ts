import type { Env } from '../env.js';
import type { Run, EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { ToolRegistry } from '../tools/registry.js';
import { validateTarget } from '../security/ssrf.js';
import { sanitizeInput, detectSecretInInput } from '../security/validation.js';

/**
 * Playbook agent: Deterministic diagnostic flow
 * Always available, does not require LLM
 */

export interface PlaybookResult {
    runId: string;
    evidence: EvidenceCard[];
    summary: {
        whatChecked: string[];
        whatFound: string[];
        nextSteps: string[];
    };
    messages: Array<{ role: 'assistant'; content: string; timestamp: string }>;
}

export async function runPlaybook(
    symptom: string,
    sessionId: string,
    toolRegistry: ToolRegistry,
    env: Env,
    logger: Logger
): Promise<PlaybookResult> {
    const runId = `run_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const evidence: EvidenceCard[] = [];
    const messages: Array<{ role: 'assistant'; content: string; timestamp: string }> = [];
    const whatChecked: string[] = [];
    const whatFound: string[] = [];
    const nextSteps: string[] = [];

    function addMessage(content: string) {
        messages.push({
            role: 'assistant',
            content,
            timestamp: new Date().toISOString(),
        });
        logger.info('Playbook message', { runId, content });
    }

    // Sanitize and validate input
    const sanitized = sanitizeInput(symptom);

    // Check for secrets in input
    const secretCheck = detectSecretInInput(sanitized);
    if (secretCheck.detected) {
        addMessage(
            '⚠️ Warning: Your input appears to contain a token or API key. Please do not share secrets. I will not store this input.'
        );
        return {
            runId,
            evidence: [],
            summary: { whatChecked: [], whatFound: ['Secret pattern detected in input'], nextSteps: ['Remove secrets and try again'] },
            messages,
        };
    }

    addMessage(`🔍 Starting network diagnostics for: "${sanitized}"`);
    addMessage('Running playbook mode (deterministic checks)...');

    // Parse target from symptom
    const target = parseTarget(sanitized);

    if (!target) {
        addMessage('❌ Could not identify a target domain, IP, or URL from your symptom.');
        nextSteps.push('Please provide a specific domain or URL (e.g., "google.com" or "https://example.com")');
        return { runId, evidence, summary: { whatChecked, whatFound, nextSteps }, messages };
    }

    addMessage(`🎯 Target detected: ${target}`);

    // Validate target for SSRF
    const validation = validateTarget(target);
    if (!validation.valid) {
        addMessage(`⛔ Target blocked: ${validation.error}`);
        whatFound.push(`SSRF protection blocked target: ${validation.error}`);
        nextSteps.push('Use a public domain or IP address');
        return { runId, evidence, summary: { whatChecked, whatFound, nextSteps }, messages };
    }

    // Step 1: DNS DoH check
    addMessage('📡 Step 1: Checking DNS resolution...');
    whatChecked.push('DNS resolution via Cloudflare and Google DoH');

    try {
        const dnsResult = await toolRegistry.execute('dns_doh', { target }, env, logger);

        if (dnsResult.success && dnsResult.evidence) {
            evidence.push(dnsResult.evidence);
            const payload = dnsResult.evidence.payload as any;

            if (payload.anomalies && payload.anomalies.length > 0) {
                addMessage(`⚠️ DNS issues detected: ${payload.anomalies.join(', ')}`);
                whatFound.push(`DNS problems: ${payload.anomalies.join(', ')}`);

                // Stop early on hard DNS failure
                if (payload.records.length === 0) {
                    addMessage('🛑 Cannot proceed: DNS resolution completely failed.');
                    nextSteps.push('Check if the domain exists');
                    nextSteps.push('Verify DNS configuration with domain registrar');
                    nextSteps.push('Try alternative DNS servers');
                    return { runId, evidence, summary: { whatChecked, whatFound, nextSteps }, messages };
                }
            } else {
                addMessage(`✅ DNS: Found ${payload.records.length} record(s)`);
                whatFound.push(`DNS resolves correctly with ${payload.records.length} record(s)`);
            }
        } else {
            addMessage(`❌ DNS check failed: ${dnsResult.error}`);
            whatFound.push(`DNS tool error: ${dnsResult.error}`);
        }
    } catch (error) {
        logger.error('DNS tool exception', { error: String(error) });
        addMessage(`❌ DNS check exception: ${error}`);
    }

    // Step 2: IP/ASN Identity
    addMessage('🌍 Step 2: Identifying IP and network ownership...');
    whatChecked.push('IP geolocation and ASN mapping (IPInfo, Team Cymru, RIPEstat)');

    // Extract IP from DNS evidence if available
    const dnsEvidence = evidence.find((e) => e.type === 'dns');
    const firstARecord = dnsEvidence?.payload?.records?.find((r: any) => r.type === 'A');
    const ip = firstARecord?.value;

    if (ip) {
        try {
            const identityResult = await toolRegistry.execute('identity', { target: ip }, env, logger);

            if (identityResult.success && identityResult.evidence) {
                evidence.push(identityResult.evidence);
                const payload = identityResult.evidence.payload as any;

                const location = payload.geo?.city ? `${payload.geo.city}, ${payload.geo.country}` : payload.geo?.country || 'Unknown';
                const asn = payload.asn?.name || payload.asn?.number || 'Unknown';

                addMessage(`✅ IP Identity: ${ip} → ${location} (ASN: ${asn})`);
                whatFound.push(`IP ${ip} located in ${location}, operated by ${asn}`);

                if (payload.degraded) {
                    addMessage('⚠️ Note: Some identity sources unavailable (Team Cymru soft-fail)');
                }
            } else {
                addMessage(`⚠️ IP identity check failed: ${identityResult.error}`);
            }
        } catch (error) {
            logger.error('Identity tool exception', { error: String(error) });
            addMessage(`❌ Identity check exception: ${error}`);
        }
    } else {
        addMessage('⚠️ No A record found, skipping IP identity check');
    }

    // Step 3: HTTP Probe
    addMessage('🌐 Step 3: Probing HTTP/HTTPS connectivity...');
    whatChecked.push('HTTP/HTTPS reachability and response');

    try {
        const httpResult = await toolRegistry.execute('http_probe', { target }, env, logger);

        if (httpResult.success && httpResult.evidence) {
            evidence.push(httpResult.evidence);
            const payload = httpResult.evidence.payload as any;

            if (payload.error) {
                addMessage(`❌ HTTP probe failed: ${payload.error}`);
                whatFound.push(`Site unreachable: ${payload.error}`);
                nextSteps.push('Check if the site is down');
                nextSteps.push('Verify firewall rules');
                nextSteps.push('Test from different networks');
            } else {
                const status = payload.status;
                const timing = payload.timing?.total;

                addMessage(`✅ HTTP: ${status} ${payload.statusText} (${timing}ms)`);
                whatFound.push(`Site responding with HTTP ${status} in ${timing}ms`);

                if (status >= 400) {
                    whatFound.push(`HTTP error status: ${status}`);
                    nextSteps.push('Check server logs for error details');
                }

                if (payload.redirectChain) {
                    addMessage(`🔀 Redirect detected: ${payload.redirectChain.join(' → ')}`);
                }
            }
        } else {
            addMessage(`❌ HTTP probe failed: ${httpResult.error}`);
        }
    } catch (error) {
        logger.error('HTTP probe exception', { error: String(error) });
        addMessage(`❌ HTTP probe exception: ${error}`);
    }

    // Step 4: Cloudflare Radar context
    addMessage('📊 Step 4: Checking Cloudflare Radar for internet-wide context...');
    whatChecked.push('Cloudflare Radar domain ranking and context');

    try {
        const radarResult = await toolRegistry.execute('radar', { target }, env, logger);

        if (radarResult.success && radarResult.evidence) {
            evidence.push(radarResult.evidence);
            const payload = radarResult.evidence.payload as any;

            if (payload.ranking) {
                addMessage(`📈 Radar: Domain ranked #${payload.ranking.global} globally`);
                whatFound.push(`Domain popularity: Top ${payload.ranking.global}`);
            } else {
                addMessage('ℹ️ Radar: No ranking data available for this domain');
            }

            if (payload.categories && payload.categories.length > 0) {
                addMessage(`🏷️ Categories: ${payload.categories.join(', ')}`);
            }
        } else {
            addMessage(`⚠️ Radar check failed: ${radarResult.error || 'No data available'}`);
        }
    } catch (error) {
        logger.error('Radar tool exception', { error: String(error) });
        addMessage(`⚠️ Radar check exception: ${error}`);
    }

    // Generate summary and next steps
    addMessage('\n📋 Summary:');
    addMessage(`What I checked: ${whatChecked.join(', ')}`);
    addMessage(`What I found: ${whatFound.join('; ')}`);

    // Intelligent next steps
    if (whatFound.some((f) => f.includes('unreachable') || f.includes('failed'))) {
        if (!nextSteps.includes('Check if the site is down')) {
            nextSteps.push('Verify the site is operational from another device/network');
        }
    }

    if (whatFound.some((f) => f.includes('HTTP 5'))) {
        nextSteps.push('Check server health and resources');
        nextSteps.push('Review server error logs');
    }

    if (whatFound.some((f) => f.includes('DNS'))) {
        nextSteps.push('Verify DNS propagation worldwide');
    }

    if (nextSteps.length === 0) {
        nextSteps.push('No critical issues detected');
        nextSteps.push('Site appears to be functioning normally');
    }

    addMessage(`\nNext steps: ${nextSteps.join('; ')}`);

    return {
        runId,
        evidence,
        summary: { whatChecked, whatFound, nextSteps },
        messages,
    };
}

/**
 * Parse target (domain, IP, or URL) from symptom text
 */
function parseTarget(symptom: string): string | null {
    // Look for URL pattern
    const urlMatch = symptom.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
        return urlMatch[0];
    }

    // Look for domain pattern
    const domainMatch = symptom.match(/\b([a-z0-9-]+\.)+[a-z]{2,}\b/i);
    if (domainMatch) {
        return domainMatch[0];
    }

    // Look for IP pattern
    const ipMatch = symptom.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    if (ipMatch) {
        return ipMatch[0];
    }

    return null;
}
