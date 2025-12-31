import type { Env } from '../env.js';
import type { EvidenceCard } from '@tracepilot/shared';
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
    target?: string; // Parsed and SSRF-validated target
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
    _sessionId: string,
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

    // State tracking for intelligent next steps
    let dnsHadIssues = false;
    let httpHadError = false;
    let httpPotentialBlock = false;
    let radarHadRank = false;

    // Step 1: DNS DoH check
    addMessage('📡 Step 1: Checking DNS resolution...');
    whatChecked.push('DNS resolution via Cloudflare and Google DoH');

    try {
        const dnsResult = await toolRegistry.execute('dns_doh', { target }, env, logger);

        if (dnsResult.success && dnsResult.evidence) {
            evidence.push(dnsResult.evidence);
            const payload = dnsResult.evidence.payload as any;

            if (payload.anomalies && payload.anomalies.length > 0) {
                dnsHadIssues = true;
                addMessage(`⚠️ DNS issues detected: ${payload.anomalies.join(', ')}`);
                whatFound.push(`DNS problems: ${payload.anomalies.join(', ')}`);

                // Stop early on hard DNS failure
                if (payload.records.length === 0) {
                    addMessage('🛑 Cannot proceed: DNS resolution completely failed.');
                    nextSteps.push('Check if the domain exists or is expired');
                    nextSteps.push('Verify DNS configuration with domain registrar');
                    nextSteps.push('Try using different public DNS resolvers (8.8.8.8, 1.1.1.1)');
                    return { runId, evidence, summary: { whatChecked, whatFound, nextSteps }, messages };
                }
            } else {
                addMessage(`✅ DNS: Found ${payload.records.length} record(s)`);
                whatFound.push(`DNS resolves correctly with ${payload.records.length} record(s)`);
            }
        } else {
            dnsHadIssues = true;
            addMessage(`❌ DNS check failed: ${dnsResult.error}`);
            whatFound.push(`DNS tool error: ${dnsResult.error}`);
        }
    } catch (error) {
        dnsHadIssues = true;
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
                httpHadError = true;
                addMessage(`❌ HTTP probe failed: ${payload.error}`);
                whatFound.push(`Site unreachable: ${payload.error}`);
                nextSteps.push('Check if the server or application is down');
                nextSteps.push('Verify local/network firewall rules for outgoing traffic');
                nextSteps.push('Test host reachability from different geographical regions');
            } else {
                const status = payload.status;
                const timing = payload.timing?.total;

                if (payload.potentialBlock) {
                    httpPotentialBlock = true;
                }

                addMessage(`✅ HTTP: ${status} ${payload.statusText} (${timing}ms)`);
                whatFound.push(`Site responding with HTTP ${status} in ${timing}ms`);

                if (status >= 400 && status < 600) {
                    httpHadError = true;
                    whatFound.push(`HTTP error status: ${status}`);
                    if (status >= 500) {
                        nextSteps.push('Investigate server-side logs and application health');
                    } else if (status === 403 || status === 429) {
                        nextSteps.push('Check for IP-based blocking or rate-limiting on the server');
                    }
                }

                if (payload.redirectChain) {
                    addMessage(`🔀 Redirect detected: ${payload.redirectChain.join(' → ')}`);
                    if (httpPotentialBlock) {
                        addMessage('⚠️ Note: Redirect suggests automated bot or CAPTCHA protection');
                    }
                }
            }
        } else {
            httpHadError = true;
            addMessage(`❌ HTTP probe failed: ${httpResult.error}`);
        }
    } catch (error) {
        httpHadError = true;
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
                radarHadRank = true;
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

    // Generate summary and intelligent next steps
    addMessage('\n📋 Summary:');
    addMessage(`What I checked: ${whatChecked.join(', ')}`);
    addMessage(`What I found: ${whatFound.join('; ')}`);

    // Intelligent next steps derivation
    if (dnsHadIssues) {
        nextSteps.push('Verify DNS propagation across multiple regions');
    }

    if (httpPotentialBlock) {
        nextSteps.push('Verify site accessibility using a residential IP or common browser User-Agent');
        nextSteps.push('Check if your source IP has a poor reputation (RBL lists)');
    }

    if (!dnsHadIssues && !httpHadError && !httpPotentialBlock) {
        addMessage('✅ Basic diagnostics indicate a healthy site path.');
        if (radarHadRank) {
            addMessage('📈 Note: This is an established domain with global ranking - less likely to be a basic infrastructure failure.');
        }
        nextSteps.push('Request "Deep Diagnostics" (SSL Labs / RIPE Atlas) to investigate subtle issues');
        nextSteps.push('Check local browser cache/extensions or local DNS settings');
    }

    if (nextSteps.length === 0) {
        nextSteps.push('No obvious infrastructure issues detected');
        nextSteps.push('Site appears to be functioning normally from this worker location');
    }

    addMessage(`\nNext steps: ${nextSteps.join('; ')}`);

    return {
        runId,
        target, // Return validated target for storage
        evidence,
        summary: { whatChecked, whatFound: Array.from(new Set(whatFound)), nextSteps: Array.from(new Set(nextSteps)) },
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

/**
 * Streaming variant of playbook
 * Emits SSE events incrementally instead of buffering
 * 
 * Takes storage as parameter (consistent with index.ts pattern)
 */
export async function runPlaybookStreaming(
    symptom: string,
    _sessionId: string,
    toolRegistry: ToolRegistry,
    env: Env,
    logger: Logger,
    storage: any, // KVStorage - avoiding circular import
    writer: WritableStreamDefaultWriter<string>
): Promise<string> {
    // Import SSE encoder
    const { SSEEncoder } = await import('../utils/sse.js');

    const runId = `run_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const evidence: EvidenceCard[] = [];
    const whatChecked: string[] = [];
    const whatFound: string[] = [];
    const nextSteps: string[] = [];

    // Emit runId at start
    await writer.write(
        SSEEncoder.encode({
            type: 'run.started',
            data: { runId },
        })
    );

    async function emitDelta(content: string) {
        await writer.write(
            SSEEncoder.encode({
                type: 'assistant.delta',
                data: { text: content },
            })
        );
        logger.info('Playbook streaming message', { runId, content });
    }

    async function emitToolStarted(tool: string, target: string) {
        await writer.write(
            SSEEncoder.encode({
                type: 'tool.started',
                data: { tool, target },
            })
        );
    }

    async function emitToolResult(evidenceCard: EvidenceCard) {
        await writer.write(
            SSEEncoder.encode({
                type: 'tool.result',
                data: { evidence: evidenceCard },
            })
        );
    }

    // Sanitize and validate input (same as runPlaybook)
    const sanitized = sanitizeInput(symptom);

    const secretCheck = detectSecretInInput(sanitized);
    if (secretCheck.detected) {
        await emitDelta(
            '⚠️ Warning: Your input appears to contain a token or API key. Please do not share secrets.'
        );
        await writer.write(
            SSEEncoder.encode({
                type: 'error',
                data: { message: 'Secret detected in input', code: 'SECRET_DETECTED' },
            })
        );
        await writer.close();
        return runId;
    }

    await emitDelta(`🔍 Starting network diagnostics for: "${sanitized}"`);
    await emitDelta('Running playbook mode (deterministic checks)...');

    // Parse and validate target
    const target = parseTarget(sanitized);

    if (!target) {
        await emitDelta('❌ Could not identify a target domain, IP, or URL from your symptom.');
        nextSteps.push('Please provide a specific domain or URL');

        await writer.write(
            SSEEncoder.encode({
                type: 'agent.summary',
                data: { whatChecked, whatFound, nextSteps },
            })
        );
        await writer.close();
        return runId;
    }

    await emitDelta(`🎯 Target detected: ${target}`);

    // SSRF validation
    const validation = validateTarget(target);
    if (!validation.valid) {
        await emitDelta(`⛔ Target blocked: ${validation.error}`);
        whatFound.push(`SSRF protection blocked target: ${validation.error}`);

        await writer.write(
            SSEEncoder.encode({
                type: 'agent.summary',
                data: { whatChecked, whatFound, nextSteps },
            })
        );
        await writer.close();
        return runId;
    }

    // Run diagnostic steps (DNS, Identity, HTTP, Radar)
    // This is a simplified version - in production, mirror all runPlaybook logic
    await emitDelta('📡 Step 1: Checking DNS resolution...');
    whatChecked.push('DNS resolution via Cloudflare and Google DoH');

    try {
        await emitToolStarted('dns_doh', target);
        const dnsResult = await toolRegistry.execute('dns_doh', { target }, env, logger);

        if (dnsResult.success && dnsResult.evidence) {
            evidence.push(dnsResult.evidence);
            await emitToolResult(dnsResult.evidence);

            const payload = dnsResult.evidence.payload as any;
            if (payload.anomalies && payload.anomalies.length > 0) {
                await emitDelta(`⚠️ DNS issues detected: ${payload.anomalies.join(', ')}`);
                whatFound.push(`DNS problems: ${payload.anomalies.join(', ')}`);
            } else {
                await emitDelta(`✅ DNS: Found ${payload.records.length} record(s)`);
                whatFound.push(`DNS resolves correctly with ${payload.records.length} record(s)`);
            }
        }
    } catch (error) {
        logger.error('DNS tool exception', { error: String(error) });
        await emitDelta(`❌ DNS check exception: ${error}`);
    }

    // Save run to KV before emitting summary
    const run = {
        id: runId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        symptom,
        target, // Store validated target
        mode: 'playbook' as const,
        status: 'completed' as const,
        evidence,
        messages: [],
        toolCalls: evidence.map((e) => ({
            tool: e.type,
            timestamp: e.timestamp,
            success: true,
        })),
        summary: { whatChecked, whatFound, nextSteps },
    };

    await storage.saveRun(runId, run);

    // Final summary event
    await writer.write(
        SSEEncoder.encode({
            type: 'agent.summary',
            data: { whatChecked, whatFound, nextSteps },
        })
    );
    await writer.close();

    return runId;
}

