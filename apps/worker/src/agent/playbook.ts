import type { Env } from '../env.js';
import type { EvidenceCard } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { ToolRegistry } from '../tools/registry.js';
import { validateTarget } from '../security/ssrf.js';
import { sanitizeInput, detectSecretInInput } from '../security/validation.js';
import { executeStep, type StepContext, extractHost } from './playbook-steps.js';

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

    // State tracking note: Signal derivation now handled by deriveSignalsFromEvidence()
    // instead of inline boolean tracking. This enables code reuse between JSON and streaming modes.

    // Initialize step context
    const context: StepContext = {
        target,
        host: extractHost(target),
    };

    // Step 1: DNS DoH check
    addMessage('📡 Step 1: Checking DNS resolution...');

    const dnsResult = await executeStep('dns_doh', { target }, context, toolRegistry, env, logger, evidence, whatChecked);

    if (dnsResult.success) {
        const dnsEvidence = evidence.find((e) => e.type === 'dns');
        const payload = dnsEvidence?.payload as any;

        if (payload && payload.anomalies && payload.anomalies.length > 0) {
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
        } else if (payload && payload.records) {
            addMessage(`✅ DNS: Found ${payload.records.length} record(s)`);
            whatFound.push(`DNS resolves correctly with ${payload.records.length} record(s)`);
        }

        // Update context with IP if found
        const firstARecord = payload.records?.find((r: any) => r.type === 'A');
        if (firstARecord) {
            context.ip = firstARecord.value;
        }
    } else {
        addMessage(`❌ DNS check failed: ${dnsResult.error}`);
        whatFound.push(`DNS tool error: ${dnsResult.error}`);
    }


    // Step 2: IP/ASN Identity
    addMessage('🌍 Step 2: Identifying IP and network ownership...');

    // Use IP from context (extracted by DNS step)
    if (context.ip) {
        const identityResult = await executeStep(
            'identity',
            { target: context.ip },
            context,
            toolRegistry,
            env,
            logger,
            evidence,
            whatChecked
        );

        if (identityResult.success) {
            const identityEvidence = evidence.find((e) => e.type === 'identity');
            const payload = identityEvidence?.payload as any;

            if (payload) {
                const location = payload.geo?.city
                    ? `${payload.geo.city}, ${payload.geo.country}`
                    : payload.geo?.country || 'Unknown';
                const asn = payload.asn?.name || payload.asn?.number || 'Unknown';

                addMessage(`✅ IP Identity: ${context.ip} → ${location} (ASN: ${asn})`);
                whatFound.push(`IP ${context.ip} located in ${location}, operated by ${asn}`);

                if (payload.degraded) {
                    addMessage('⚠️ Note: Some identity data sources unavailable (degraded mode)');
                }
            }
        } else {
            addMessage(`❌ Identity check failed: ${identityResult.error}`);
        }
    } else {
        addMessage('ℹ️ Skipping identity check (no IP found in DNS)');
    }


    // Step 3: HTTP probe
    addMessage('🌐 Step 3: Probing HTTP/HTTPS connectivity...');

    const httpResult = await executeStep('http_probe', { target }, context, toolRegistry, env, logger, evidence, whatChecked);

    if (httpResult.success) {
        const httpEvidence = evidence.find((e) => e.type === 'http');
        const payload = httpEvidence?.payload as any;

        if (payload) {
            const status = payload.status || 0;
            const timing = payload.timing?.total || 0;

            addMessage(`✅ HTTP: ${status} in ${timing}ms`);
            whatFound.push(`Site responding with HTTP ${status} (${timing}ms)`);

            if (status >= 400 && status < 600) {
                whatFound.push(`HTTP error status: ${status}`);
                if (status >= 500) {
                    nextSteps.push('Investigate server-side logs and application health');
                } else if (status === 403 || status === 429) {
                    nextSteps.push('Check for IP-based blocking or rate-limiting on the server');
                }
            }

            if (payload.redirectChain) {
                addMessage(`🔀 Redirect detected: ${payload.redirectChain.join(' → ')}`);
                if (payload.potentialBlock) {
                    addMessage('⚠️ Note: Redirect suggests automated bot or CAPTCHA protection');
                }
            }
        }
    } else {
        addMessage(`❌ HTTP probe failed: ${httpResult.error}`);
    }

    // Step 4: Cloudflare Radar context
    addMessage('📊 Step 4: Checking Cloudflare Radar for internet-wide context...');

    const radarResult = await executeStep('radar', { target }, context, toolRegistry, env, logger, evidence, whatChecked);

    if (radarResult.success) {
        const radarEvidence = evidence.find((e) => e.type === 'radar');
        const payload = radarEvidence?.payload as any;

        if (payload) {
            if (payload.ranking) {
                addMessage(`📈 Radar: Domain ranked #${payload.ranking.global} globally`);
                whatFound.push(`Domain popularity: Top ${payload.ranking.global}`);
            } else {
                addMessage('✅ Basic diagnostics indicate a healthy site path.');
                if (signals.radarHadRank) {
                    addMessage('📈 Note: This is an established domain with global ranking - less likely to be a basic infrastructure failure.');
                }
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
         * Helper: Extract diagnostic signals from evidence cards
         */
        interface DiagnosticSignals {
            dnsHadIssues: boolean;
            dnsAnomalies: string[];
            dnsRecordCount: number;
            httpHadError: boolean;
            httpPotentialBlock: boolean;
            httpBlockReason?: string;
            httpRedirectChain?: string[];
            radarHadRank: boolean;
        }

        function deriveSignalsFromEvidence(evidence: EvidenceCard[]): DiagnosticSignals {
            const signals: DiagnosticSignals = {
                dnsHadIssues: false,
                dnsAnomalies: [],
                dnsRecordCount: 0,
                httpHadError: false,
                httpPotentialBlock: false,
                radarHadRank: false,
            };

            // Analyze DNS evidence
            const dnsEvidence = evidence.find((e) => e.type === 'dns');
            if (dnsEvidence) {
                const dnsPayload = dnsEvidence.payload as any;
                signals.dnsRecordCount = dnsPayload.records?.length || 0;
                signals.dnsAnomalies = dnsPayload.anomalies || [];

                // DNS had issues if: anomalies exist, zero records, or tool failed
                if (signals.dnsAnomalies.length > 0 || signals.dnsRecordCount === 0) {
                    signals.dnsHadIssues = true;
                }
            } else {
                // No DNS evidence means tool completely failed
                signals.dnsHadIssues = true;
            }

            // Analyze HTTP evidence
            const httpEvidence = evidence.find((e) => e.type === 'http');
            if (httpEvidence) {
                const httpPayload = httpEvidence.payload as any;

                if (httpPayload.error) {
                    signals.httpHadError = true;
                }

                if (httpPayload.status && (httpPayload.status >= 400 && httpPayload.status < 600)) {
                    signals.httpHadError = true;
                }

                if (httpPayload.potentialBlock) {
                    signals.httpPotentialBlock = true;
                    signals.httpBlockReason = httpPayload.blockReason;
                }

                if (httpPayload.redirectChain) {
                    signals.httpRedirectChain = httpPayload.redirectChain;
                }
            }

            // Analyze Radar evidence
            const radarEvidence = evidence.find((e) => e.type === 'radar');
            if (radarEvidence) {
                const radarPayload = radarEvidence.payload as any;
                if (radarPayload.ranking && radarPayload.ranking.global) {
                    signals.radarHadRank = true;
                }
            }

            return signals;
        }

        /**
         * Helper: Compute intelligent next steps from diagnostic signals
         */
        function computeNextSteps(signals: DiagnosticSignals): string[] {
            const nextSteps: string[] = [];

            // DNS-related next steps
            if (signals.dnsHadIssues) {
                if (signals.dnsAnomalies.length > 0) {
                    // Specific anomalies detected
                    nextSteps.push('Verify DNS propagation across multiple regions');
                } else if (signals.dnsRecordCount === 0) {
                    // Zero records
                    nextSteps.push('Check if the domain exists or is expired');
                    nextSteps.push('Verify DNS configuration with domain registrar');
                } else {
                    // Tool failure but no specific anomalies found
                    nextSteps.push('Retry DNS resolution using different public resolvers (8.8.8.8, 1.1.1.1)');
                }
            }

            // Bot-block related next steps
            if (signals.httpPotentialBlock) {
                nextSteps.push('Verify site accessibility using a residential IP or common browser User-Agent');
                nextSteps.push('Check if your source IP has a poor reputation (RBL lists)');
            }

            // Healthy path - suggest deep diagnostics
            if (!signals.dnsHadIssues && !signals.httpHadError && !signals.httpPotentialBlock) {
                if (signals.radarHadRank) {
                    // Established domain, suggest advanced diagnostics
                    nextSteps.push('Request "Deep Diagnostics" (SSL Labs / RIPE Atlas) to investigate subtle issues');
                }
                nextSteps.push('Check local browser cache/extensions or local DNS settings');
            }

            // Fallback
            if (nextSteps.length === 0) {
                nextSteps.push('No obvious infrastructure issues detected');
                nextSteps.push('Site appears to be functioning normally from this worker location');
            }

            return nextSteps;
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

                        if (payload.records.length === 0) {
                            await emitDelta('🛑 Cannot proceed: DNS resolution completely failed.');
                            whatFound.push('DNS resolution failed - no records found');
                            nextSteps.push('Check if the domain exists or is expired');
                            nextSteps.push('Verify DNS configuration with domain registrar');

                            await writer.write(
                                SSEEncoder.encode({
                                    type: 'agent.summary',
                                    data: { whatChecked, whatFound, nextSteps },
                                })
                            );
                            await writer.close();
                            return runId;
                        }
                    } else {
                        await emitDelta(`✅ DNS: Found ${payload.records.length} record(s)`);
                        whatFound.push(`DNS resolves correctly with ${payload.records.length} record(s)`);
                    }
                } else {
                    await emitDelta(`❌ DNS check failed: ${dnsResult.error || 'Unknown error'}`);
                    whatFound.push('DNS check failed');
                }
            } catch (error) {
                logger.error('DNS tool exception', { error: String(error) });
                await emitDelta(`❌ DNS check exception: ${error}`);
                whatFound.push('DNS tool error');
            }

            // Step 2: IP/ASN Identity
            await emitDelta('🌍 Step 2: Identifying IP and network ownership...');
            whatChecked.push('IP geolocation and ASN mapping (IPInfo, Team Cymru, RIPEstat)');

            const dnsEvidence = evidence.find((e) => e.type === 'dns');
            const firstARecord = dnsEvidence?.payload?.records?.find((r: any) => r.type === 'A');
            const ip = firstARecord?.value;

            if (ip) {
                try {
                    await emitToolStarted('identity', ip);
                    const identityResult = await toolRegistry.execute('identity', { target: ip }, env, logger);

                    if (identityResult.success && identityResult.evidence) {
                        evidence.push(identityResult.evidence);
                        await emitToolResult(identityResult.evidence);

                        const payload = identityResult.evidence.payload as any;
                        const location = payload.geo?.city ? `${payload.geo.city}, ${payload.geo.country}` : payload.geo?.country || 'Unknown';
                        const asn = payload.asn?.name || payload.asn?.number || 'Unknown';

                        await emitDelta(`✅ IP Identity: ${ip} → ${location} (ASN: ${asn})`);
                        whatFound.push(`IP ${ip} located in ${location}, operated by ${asn}`);

                        if (payload.degraded) {
                            await emitDelta('⚠️ Note: Some identity sources unavailable (Team Cymru soft-fail)');
                        }
                    } else {
                        await emitDelta(`⚠️ IP identity check failed: ${identityResult.error || 'Unknown error'}`);
                    }
                } catch (error) {
                    logger.error('Identity tool exception', { error: String(error) });
                    await emitDelta(`❌ Identity check exception: ${error}`);
                }
            } else {
                await emitDelta('⚠️ No A record found, skipping IP identity check');
            }

            // Step 3: HTTP Probe
            await emitDelta('🌐 Step 3: Probing HTTP/HTTPS connectivity...');
            whatChecked.push('HTTP/HTTPS reachability and response');

            try {
                await emitToolStarted('http_probe', target);
                const httpResult = await toolRegistry.execute('http_probe', { target }, env, logger);

                if (httpResult.success && httpResult.evidence) {
                    evidence.push(httpResult.evidence);
                    await emitToolResult(httpResult.evidence);

                    const payload = httpResult.evidence.payload as any;

                    if (payload.error) {
                        await emitDelta(`❌ HTTP probe failed: ${payload.error}`);
                        whatFound.push(`Site unreachable: ${payload.error}`);
                    } else {
                        const status = payload.status;
                        const timing = payload.timing?.total;

                        // Bot-block detection with explicit whatFound
                        if (payload.potentialBlock) {
                            const redirectInfo = payload.redirectChain ? ` (redirect to ${payload.redirectChain.join(' → ')})` : '';
                            const reasonMap: Record<string, string> = {
                                bot_protection: 'CAPTCHA/bot protection',
                                rate_limited: 'rate limiting',
                                forbidden: 'access forbidden'
                            };
                            const reasonText = payload.blockReason ? reasonMap[payload.blockReason] || payload.blockReason : 'potential block';
                            whatFound.push(`Bot protection detected: ${reasonText}${redirectInfo}`);
                        }

                        await emitDelta(`✅ HTTP: ${status} ${payload.statusText} (${timing}ms)`);
                        whatFound.push(`Site responding with HTTP ${status} in ${timing}ms`);

                        if (status >= 400 && status < 600) {
                            whatFound.push(`HTTP error status: ${status}`);
                        }

                        if (payload.redirectChain) {
                            await emitDelta(`🔀 Redirect detected: ${payload.redirectChain.join(' → ')}`);
                            if (payload.potentialBlock) {
                                await emitDelta('⚠️ Note: Redirect suggests automated bot or CAPTCHA protection');
                            }
                        }
                    }
                } else {
                    await emitDelta(`❌ HTTP probe failed: ${httpResult.error || 'Unknown error'}`);
                    whatFound.push('HTTP probe failed');
                }
            } catch (error) {
                logger.error('HTTP probe exception', { error: String(error) });
                await emitDelta(`❌ HTTP probe exception: ${error}`);
                whatFound.push('HTTP tool error');
            }

            // Step 4: Cloudflare Radar context
            await emitDelta('📊 Step 4: Checking Cloudflare Radar for internet-wide context...');
            whatChecked.push('Cloudflare Radar domain ranking and context');

            try {
                await emitToolStarted('radar', target);
                const radarResult = await toolRegistry.execute('radar', { target }, env, logger);

                if (radarResult.success && radarResult.evidence) {
                    evidence.push(radarResult.evidence);
                    await emitToolResult(radarResult.evidence);

                    const payload = radarResult.evidence.payload as any;

                    if (payload.ranking) {
                        await emitDelta(`📈 Radar: Domain ranked #${payload.ranking.global} globally`);
                        whatFound.push(`Domain popularity: Top ${payload.ranking.global}`);
                    } else {
                        await emitDelta('ℹ️ Radar: No ranking data available for this domain');
                    }

                    if (payload.categories && payload.categories.length > 0) {
                        await emitDelta(`🏷️ Categories: ${payload.categories.join(', ')}`);
                    }
                } else {
                    await emitDelta(`⚠️ Radar check failed: ${radarResult.error || 'No data available'}`);
                }
            } catch (error) {
                logger.error('Radar tool exception', { error: String(error) });
                await emitDelta(`⚠️ Radar check exception: ${error}`);
            }

            // Generate summary using shared helper functions
            await emitDelta('\n📋 Summary:');
            await emitDelta(`What I checked: ${whatChecked.join(', ')}`);
            await emitDelta(`What I found: ${whatFound.join('; ')}`);

            // Derive signals and compute intelligent next steps (same logic as JSON mode)
            const signals = deriveSignalsFromEvidence(evidence);
            const computedNextSteps = computeNextSteps(signals);
            nextSteps.push(...computedNextSteps);

            // Add contextual message for healthy sites
            if (!signals.dnsHadIssues && !signals.httpHadError && !signals.httpPotentialBlock) {
                await emitDelta('✅ Basic diagnostics indicate a healthy site path.');
                if (signals.radarHadRank) {
                    await emitDelta('📈 Note: This is an established domain with global ranking - less likely to be a basic infrastructure failure.');
                }
            }

            await emitDelta(`\nNext steps: ${nextSteps.join('; ')}`);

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

