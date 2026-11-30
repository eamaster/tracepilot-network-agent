import type { Env } from '../env.js';
import { Logger } from '../middleware/logging.js';
import { ToolRegistry } from '../tools/registry.js';
import type { IStorage, Session } from '../storage/kv-storage.js';
import { callLLM, callLLMSynthesis } from '../llm/client.js';
import { validateTarget } from '../security/ssrf.js';
import { SSEEncoder } from '../utils/sse.js';
import type { AgentPlan, EvidenceCard } from '@tracepilot/shared';

/**
 * Core agent logic for multi-turn conversation and dynamic tool planning
 */

export interface AgentTurnParams {
    sessionId: string;
    message: string;
    runId?: string;
    confirmedTools?: string[];
    env: Env;
    toolRegistry: ToolRegistry;
    storage: IStorage;
    logger: Logger;
}

export interface AgentTurnResult {
    sessionId: string;
    runId?: string;
    response: string;
    evidence?: EvidenceCard[];
    needsConfirmation?: {
        tools: string[];
        reason: string;
    };
}

/**
 * Merge evidence arrays with robust deduplication
 * Prefers evidence.id when present, falls back to composite key
 */
function mergeEvidence(sessionEvidence: any[], runEvidence: any[]): any[] {
    const merged = [...sessionEvidence];
    const seen = new Set(
        sessionEvidence.map(e => e.id || `${e.type}:${e.title}:${e.timestamp}`)
    );

    for (const evidence of runEvidence) {
        const key = evidence.id || `${evidence.type}:${evidence.title}:${evidence.timestamp}`;
        if (!seen.has(key)) {
            merged.push(evidence);
            seen.add(key);
        }
    }
    return merged;
}

/**
 * Build system context message with current target and run state
 */
function buildSystemContext(session: Session): string {
    let context = 'SYSTEM CONTEXT:\n';

    if (session.target) {
        context += `- Current target: ${session.target}\n`;
    } else {
        context += '- Current target: none\n';
    }

    if (session.currentRunId) {
        context += `- Current runId: ${session.currentRunId}\n`;
    }

    if (session.lastSummary) {
        context += `- Previous findings: ${session.lastSummary.whatFound.join('; ')}\n`;
    }

    if (session.evidence.length > 0) {
        context += `- Evidence available: ${session.evidence.length} items\n`;
    }

    return context;
}

/**
 * Build data-driven fallback response when LLM is unavailable
 * Uses stored session data (summary, evidence, target) to provide helpful context
 */
function buildFallbackResponse(session: Session, errorMessage: string): string {
    const lines: string[] = [];

    // Friendly header explaining why LLM is unavailable
    if (errorMessage.includes('Workers AI binding')) {
        lines.push('⚠️ **LLM agent mode is currently unavailable** (Workers AI binding not configured).');
    } else {
        lines.push('⚠️ **LLM agent mode temporarily unavailable** (service error).');
    }

    lines.push('');

    // Provide data-driven context from stored session
    if (session.target) {
        lines.push(`Based on the latest diagnostic run for **${session.target}**, here's what I found:`);
        lines.push('');
    }

    if (session.lastSummary) {
        const { whatChecked, whatFound, nextSteps } = session.lastSummary;

        if (whatChecked && whatChecked.length > 0) {
            lines.push('**What was checked:**');
            whatChecked.forEach(item => lines.push(`- ${item}`));
            lines.push('');
        }

        if (whatFound && whatFound.length > 0) {
            lines.push('**Key findings:**');
            whatFound.forEach(item => lines.push(`- ${item}`));
            lines.push('');
        }

        if (nextSteps && nextSteps.length > 0) {
            lines.push('**Suggested next steps:**');
            nextSteps.forEach(item => lines.push(`- ${item}`));
            lines.push('');
        }
    } else if (session.evidence.length > 0) {
        // Fallback: show evidence count if no summary available
        lines.push(`I have ${session.evidence.length} evidence item(s) from the diagnostic run.`);
        lines.push('');
    } else {
        lines.push('No diagnostic data is currently available. Try running a new diagnostic first.');
        lines.push('');
    }

    // Helpful note about enabling full agent mode
    if (errorMessage.includes('Workers AI binding')) {
        lines.push('💡 To enable full conversational agent mode, configure `Workers AI binding` in the worker environment.');
    }

    return lines.join('\n');
}


/**
 * Run a single agent turn (JSON mode)
 */
export async function runAgentTurn(params: AgentTurnParams): Promise<AgentTurnResult> {
    const { sessionId, message, runId, confirmedTools, env, toolRegistry, storage, logger } = params;

    logger.info('Agent turn started', { sessionId, runId, messageLength: message.length });

    // Load or create session
    let session = await storage.getSession(sessionId);
    if (!session) {
        logger.info('Creating new session (no existing session found)', { sessionId });
        session = {
            sessionId,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            conversationHistory: [],
            evidence: [],
        };
    } else {
        logger.info('Loaded existing session', {
            sessionId,
            historyLength: session.conversationHistory.length,
            evidenceCount: session.evidence.length,
            target: session.target
        });
    }

    // **CRITICAL FIX**: Load run context - try params.runId first, fall back to session.currentRunId
    const runIdToLoad = runId || session.currentRunId;

    if (runIdToLoad) {
        const run = await storage.getRun(runIdToLoad);
        if (run) {
            logger.info('Loading run context', {
                runId: runIdToLoad,
                source: runId ? 'params' : 'session fallback',
                target: run.target
            });
            session.currentRunId = run.id;
            session.target = run.target;
            session.lastSummary = run.summary;

            // Merge run evidence into session evidence (robust deduplication)
            session.evidence = mergeEvidence(session.evidence, run.evidence);
            logger.info('Run context merged', {
                evidenceCount: session.evidence.length,
                target: session.target
            });
        } else {
            logger.warn('RunId provided but run not found', { runId: runIdToLoad });
        }
    }

    // Append user message to conversation
    session.conversationHistory.push({
        role: 'user',
        content: message,
        timestamp: new Date().toISOString(),
    });

    // Build tool catalog dynamically from ToolRegistry
    const toolCatalog = toolRegistry.getAllDefinitions();

    // Build system context message with current target and run info
    const systemContext = buildSystemContext(session);

    // Prepare messages for LLM (include system context as first message)
    const llmMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
        { role: 'system', content: systemContext },
        ...session.conversationHistory.map((msg) => ({
            role: msg.role as 'user' | 'assistant',
            content: msg.content,
        }))
    ];

    // Call LLM to generate plan
    let plan: AgentPlan;
    try {
        plan = await callLLM({
            messages: llmMessages,
            toolCatalog,
            evidence: session.evidence,
            env,
            logger
        });
    } catch (error) {
        logger.error('LLM call failed in agent turn', { error: String(error) });
        throw error;
    }

    // Handle different plan actions
    if (plan.action === 'assistant_response') {
        // Direct response
        session.conversationHistory.push({
            role: 'assistant',
            content: plan.content,
            timestamp: new Date().toISOString(),
        });

        session.updatedAt = new Date().toISOString();
        await storage.saveSession(sessionId, session);

        return {
            sessionId,
            response: plan.content,
        };
    }

    if (plan.action === 'needs_clarification') {
        // Ask user for clarification
        session.conversationHistory.push({
            role: 'assistant',
            content: plan.question,
            timestamp: new Date().toISOString(),
        });

        session.updatedAt = new Date().toISOString();
        await storage.saveSession(sessionId, session);

        return {
            sessionId,
            response: plan.question,
        };
    }

    if (plan.action === 'app_actions') {
        // In JSON mode, we just return the actions
        session.conversationHistory.push({
            role: 'assistant',
            content: "Triggering app actions.",
            timestamp: new Date().toISOString(),
        });
        await storage.saveSession(sessionId, session);

        return {
            sessionId,
            response: "Triggering app actions.",
            // Note: AgentTurnResult doesn't currently have an actions field, 
            // but we can add it or handle it via a separate flow.
            // For now, minimal support.
        };
    }

    if (plan.action === 'tool_requests') {
        // Execute requested tools
        const newEvidence: EvidenceCard[] = [];
        const deepToolsRequested: string[] = [];

        for (const toolReq of plan.tools) {
            const { toolName, input } = toolReq;

            // Validate tool exists
            const toolDef = toolRegistry.getDefinition(toolName);
            if (!toolDef) {
                logger.warn('LLM requested non-existent tool', { toolName });
                continue;
            }

            // Check if this is a deep tool
            const isDeep = toolDef.category === 'deep' || toolDef.requiresSecret;

            if (isDeep && (!confirmedTools || !confirmedTools.includes(toolName))) {
                // Deep tool needs confirmation
                deepToolsRequested.push(toolName);
                continue;
            }

            // Auto-fill missing tool targets from session
            if (!input.target && session.target) {
                input.target = session.target;
                logger.info('Auto-filled tool target from session', { toolName, target: session.target });
            }

            // Validate and execute tool
            try {
                // SSRF validation for target-based tools
                if (input.target) {
                    const validation = validateTarget(input.target);
                    if (!validation.valid) {
                        logger.warn('SSRF validation failed for tool input', {
                            toolName,
                            target: input.target,
                            error: validation.error,
                        });
                        continue;
                    }
                }

                // Check if tool has async adapter
                if (toolRegistry.hasAsyncAdapter(toolName)) {
                    // Start async job
                    const adapter = toolRegistry.getAsyncAdapter(toolName)!;
                    const jobInfo = await adapter.start(input, env, logger);

                    logger.info('Started async job', { toolName, jobInfo });

                    // Store job info in session (we'll poll later)
                    // For now, just acknowledge job started
                    session.conversationHistory.push({
                        role: 'assistant',
                        content: `Started ${toolName} analysis. This will take a few minutes to complete. I'll update you when results are available.`,
                        timestamp: new Date().toISOString(),
                    });
                } else {
                    // Execute tool immediately
                    const result = await toolRegistry.execute(toolName, input as any, env, logger);

                    if (result.success && result.evidence) {
                        newEvidence.push(result.evidence);
                        session.evidence.push(result.evidence);
                    }
                }
            } catch (error) {
                logger.error('Tool execution failed in agent', { toolName, error: String(error) });
            }
        }

        // If deep tools were requested but not confirmed, pause and ask for confirmation
        if (deepToolsRequested.length > 0) {
            session.updatedAt = new Date().toISOString();
            await storage.saveSession(sessionId, session);

            return {
                sessionId,
                response: `I'd like to run deeper diagnostics: ${deepToolsRequested.join(', ')}. These may take a few minutes. Proceed?`,
                needsConfirmation: {
                    tools: deepToolsRequested,
                    reason: 'These tools require additional time or API access for detailed analysis',
                },
            };
        }

        // Summarize findings (Synthesis pass)
        let responseContent = '';
        if (newEvidence.length > 0) {
            responseContent = await callLLMSynthesis({
                messages: session.conversationHistory.map(m => ({ role: m.role as any, content: m.content })),
                evidence: session.evidence,
                env,
                logger
            });
        } else {
            responseContent = 'Analysis completed, but no conclusive evidence was found.';
        }

        session.conversationHistory.push({
            role: 'assistant',
            content: responseContent,
            timestamp: new Date().toISOString(),
        });

        session.updatedAt = new Date().toISOString();
        await storage.saveSession(sessionId, session);

        return {
            sessionId,
            response: responseContent,
            evidence: newEvidence,
        };
    }

    // Fallback (should not reach here due to discriminated union)
    throw new Error('Invalid agent plan action');
}

/**
 * Run agent turn with SSE streaming
 */
export async function runAgentTurnStreaming(
    params: AgentTurnParams,
    writer: WritableStreamDefaultWriter<string>
): Promise<void> {
    const { sessionId, message, runId, confirmedTools, env, toolRegistry, storage, logger } = params;

    logger.info('Agent turn streaming started', { sessionId, runId });

    try {
        // Emit session started
        await writer.write(
            SSEEncoder.encode({
                type: 'run.started',
                data: { runId: `agent_${Date.now()}`, sessionId },
            })
        );

        // Create or load session
        let session = await storage.getSession(sessionId || 'anonymous');
        if (!session) {
            logger.info('Worker: session not found, creating new', { sessionId });
            session = {
                sessionId: sessionId || 'anonymous',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                conversationHistory: [],
                evidence: [],
            };
        } else {
            logger.info('Worker: session loaded successfully', {
                sessionId,
                historyLen: session.conversationHistory.length,
                evidenceCount: session.evidence.length,
                target: session.target
            });
        }

        // **CRITICAL FIX**: Load run data when runId is provided (same as non-streaming)
        if (runId) {
            const run = await storage.getRun(runId);
            if (run) {
                logger.info('Loading run context into session (streaming)', { runId, target: run.target });
                session.currentRunId = run.id;
                session.target = run.target;
                session.lastSummary = run.summary;

                // Merge run evidence into session evidence
                session.evidence = mergeEvidence(session.evidence, run.evidence);
                logger.info('Run context merged (streaming)', {
                    evidenceCount: session.evidence.length,
                    target: session.target
                });
            } else {
                logger.warn('RunId provided but run not found (streaming)', { runId });
            }
        }

        // Append user message
        session.conversationHistory.push({
            role: 'user',
            content: message,
            timestamp: new Date().toISOString(),
        });

        // Build tool catalog
        const toolCatalog = toolRegistry.getAllDefinitions();

        // Build system context message
        const systemContext = buildSystemContext(session);

        // Prepare LLM messages (with system context)
        const llmMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
            { role: 'system', content: systemContext },
            ...session.conversationHistory.map((msg) => ({
                role: msg.role as 'user' | 'assistant',
                content: msg.content,
            }))
        ];

        // Call LLM
        let plan: AgentPlan;
        try {
            plan = await callLLM({
                messages: llmMessages,
                toolCatalog,
                evidence: session.evidence,
                env,
                logger
            });
        } catch (error) {
            // LLM failed (missing key, API error, timeout)
            // Generate data-driven fallback response using stored session data
            logger.warn('LLM call failed, generating fallback response', { error: String(error) });

            const fallbackResponse = buildFallbackResponse(session, String(error));

            // Emit as assistant message (not bare error)
            await writer.write(
                SSEEncoder.encode({
                    type: 'assistant.delta',
                    data: { text: fallbackResponse },
                })
            );

            // Save to conversation history
            session.conversationHistory.push({
                role: 'assistant',
                content: fallbackResponse,
                timestamp: new Date().toISOString(),
            });

            session.updatedAt = new Date().toISOString();
            await storage.saveSession(sessionId, session);

            await writer.close();
            return;
        }

        // Handle assistant response
        if (plan.action === 'assistant_response') {
            await writer.write(
                SSEEncoder.encode({
                    type: 'assistant.delta',
                    data: { text: plan.content },
                })
            );

            session.conversationHistory.push({
                role: 'assistant',
                content: plan.content,
                timestamp: new Date().toISOString(),
            });

            session.updatedAt = new Date().toISOString();
            await storage.saveSession(sessionId, session);

            await writer.close();
            return;
        }

        // Handle clarification
        if (plan.action === 'needs_clarification') {
            await writer.write(
                SSEEncoder.encode({
                    type: 'assistant.delta',
                    data: { text: plan.question },
                })
            );

            session.conversationHistory.push({
                role: 'assistant',
                content: plan.question,
                timestamp: new Date().toISOString(),
            });

            session.updatedAt = new Date().toISOString();
            await storage.saveSession(sessionId, session);

            await writer.close();
            return;
        }

        // Handle app actions
        if (plan.action === 'app_actions') {
            for (const action of plan.actions) {
                await writer.write(
                    SSEEncoder.encode({
                        type: 'app.action',
                        data: {
                            type: action.type,
                            params: action.params,
                        },
                    })
                );

                // For new_diagnostic, we might want to end the stream early
                if (action.type === 'new_diagnostic') {
                    // Clear history for this session if needed (optional, UI usually handles it)
                    session.conversationHistory = [];
                    session.evidence = [];
                    await storage.saveSession(sessionId, session);
                    await writer.close();
                    return;
                }
            }

            // Optionally provide an acknowledgment
            const ack = "Action(s) triggered.";
            await writer.write(SSEEncoder.encode({ type: 'assistant.delta', data: { text: ack } }));
            session.conversationHistory.push({ role: 'assistant', content: ack, timestamp: new Date().toISOString() });
            await storage.saveSession(sessionId, session);
            await writer.close();
            return;
        }

        // Handle tool requests
        if (plan.action === 'tool_requests') {
            const deepToolsRequested: string[] = [];

            for (const toolReq of plan.tools) {
                const { toolName, input } = toolReq;

                const toolDef = toolRegistry.getDefinition(toolName);
                if (!toolDef) {
                    logger.warn('LLM requested non-existent tool', { toolName });
                    continue;
                }

                const isDeep = toolDef.category === 'deep' || toolDef.requiresSecret;

                if (isDeep && (!confirmedTools || !confirmedTools.includes(toolName))) {
                    deepToolsRequested.push(toolName);
                    continue;
                }

                // Auto-fill missing tool targets from session (same as non-streaming)
                if (!input.target && session.target) {
                    input.target = session.target;
                    logger.info('Auto-filled tool target from session (streaming)', { toolName, target: session.target });
                }

                // Emit tool.started
                await writer.write(
                    SSEEncoder.encode({
                        type: 'tool.started',
                        data: { tool: toolName, target: input.target || 'N/A' },
                    })
                );

                // SSRF validation
                if (input.target) {
                    const validation = validateTarget(input.target);
                    if (!validation.valid) {
                        logger.warn('SSRF blocked', { toolName, target: input.target });
                        continue;
                    }
                }

                // Execute tool
                try {
                    if (toolRegistry.hasAsyncAdapter(toolName)) {
                        const adapter = toolRegistry.getAsyncAdapter(toolName)!;
                        await adapter.start(input, env, logger);

                        await writer.write(
                            SSEEncoder.encode({
                                type: 'assistant.delta',
                                data: {
                                    text: `Started ${toolName}. Results will be available in a few minutes.`,
                                },
                            })
                        );
                    } else {
                        const result = await toolRegistry.execute(toolName, input as any, env, logger);

                        if (result.success && result.evidence) {
                            session.evidence.push(result.evidence);

                            await writer.write(
                                SSEEncoder.encode({
                                    type: 'tool.result',
                                    data: { evidence: result.evidence },
                                })
                            );
                        }
                    }
                } catch (error) {
                    logger.error('Tool failed in streaming', { toolName, error: String(error) });
                }
            }

            // Check for deep tool confirmation needed
            if (deepToolsRequested.length > 0) {
                await writer.write(
                    SSEEncoder.encode({
                        type: 'agent.needs_confirmation',
                        data: {
                            tools: deepToolsRequested,
                            reason: 'These tools require additional time or API access',
                        },
                    })
                );

                session.updatedAt = new Date().toISOString();
                await storage.saveSession(sessionId, session);

                await writer.close();
                return;
            }

            // STEP 2: Synthesis pass
            // Only synthesize if we actually gathered new evidence
            if (session.evidence.length > 0) {
                const synthesizedResponse = await callLLMSynthesis({
                    messages: session.conversationHistory.map(m => ({ role: m.role as any, content: m.content })),
                    evidence: session.evidence,
                    env,
                    logger
                });

                await writer.write(
                    SSEEncoder.encode({
                        type: 'assistant.delta',
                        data: { text: synthesizedResponse },
                    })
                );

                session.conversationHistory.push({
                    role: 'assistant',
                    content: synthesizedResponse,
                    timestamp: new Date().toISOString(),
                });
            } else {
                const fallback = "I've completed my analysis but couldn't find any conclusive evidence.";
                await writer.write(SSEEncoder.encode({ type: 'assistant.delta', data: { text: fallback } }));
                session.conversationHistory.push({ role: 'assistant', content: fallback, timestamp: new Date().toISOString() });
            }

            session.updatedAt = new Date().toISOString();
            await storage.saveSession(sessionId, session);
        }

        await writer.close();
    } catch (error) {
        logger.error('Agent streaming failed', { error: String(error) });
        try {
            await writer.write(
                SSEEncoder.encode({
                    type: 'error',
                    data: { message: 'Agent turn failed', code: 'AGENT_ERROR' },
                })
            );
            await writer.close();
        } catch (writeError) {
            logger.error('Failed to write error to stream', { error: String(writeError) });
        }
    }
}
