import type { Env } from '../env.js';
import { Logger } from '../middleware/logging.js';
import { ToolRegistry } from '../tools/registry.js';
import type { Session } from '../storage/kv-storage.js';
import type { IStorage } from '../storage/kv-storage.js';
import { callLLM } from '../llm/client.js';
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
 * Run a single agent turn (JSON mode)
 */
export async function runAgentTurn(params: AgentTurnParams): Promise<AgentTurnResult> {
    const { sessionId, message, confirmedTools, env, toolRegistry, storage, logger } = params;

    logger.info('Agent turn started', { sessionId, messageLength: message.length });

    // Load or create session
    let session = await storage.getSession(sessionId);
    if (!session) {
        session = {
            sessionId,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            conversationHistory: [],
            evidence: [],
        };
    }

    // Append user message to conversation
    session.conversationHistory.push({
        role: 'user',
        content: message,
        timestamp: new Date().toISOString(),
    });

    // Build tool catalog dynamically from ToolRegistry
    const toolCatalog = toolRegistry.getAllDefinitions();

    // Prepare messages for LLM
    const llmMessages = session.conversationHistory.map((msg) => ({
        role: msg.role as 'user' | 'assistant',
        content: msg.content,
    }));

    // Call LLM to generate plan
    let plan: AgentPlan;
    try {
        plan = await callLLM({ messages: llmMessages, toolCatalog, env, logger });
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
                    const result = await toolRegistry.execute(toolName, input, env, logger);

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

        // Summarize findings
        let responseContent = '';
        if (newEvidence.length > 0) {
            responseContent = `I've gathered ${newEvidence.length} new piece(s) of evidence. `;
            responseContent += newEvidence.map((e) => e.title).join(', ');
        } else {
            responseContent = 'Analysis in progress.';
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
    const { sessionId, message, confirmedTools, env, toolRegistry, storage, logger } = params;

    logger.info('Agent turn streaming started', { sessionId });

    try {
        // Emit session started
        await writer.write(
            SSEEncoder.encode({
                type: 'run.started',
                data: { runId: `agent_${Date.now()}`, sessionId },
            })
        );

        // Load or create session
        let session = await storage.getSession(sessionId);
        if (!session) {
            session = {
                sessionId,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                conversationHistory: [],
                evidence: [],
            };
        }

        // Append user message
        session.conversationHistory.push({
            role: 'user',
            content: message,
            timestamp: new Date().toISOString(),
        });

        // Build tool catalog
        const toolCatalog = toolRegistry.getAllDefinitions();

        // Prepare LLM messages
        const llmMessages = session.conversationHistory.map((msg) => ({
            role: msg.role as 'user' | 'assistant',
            content: msg.content,
        }));

        // Call LLM
        let plan: AgentPlan;
        try {
            plan = await callLLM({ messages: llmMessages, toolCatalog, env, logger });
        } catch (error) {
            await writer.write(
                SSEEncoder.encode({
                    type: 'error',
                    data: { message: String(error), code: 'LLM_ERROR' },
                })
            );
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
                        const result = await toolRegistry.execute(toolName, input, env, logger);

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

            // Send summary
            const summary = `Gathered ${session.evidence.length} pieces of evidence.`;
            session.conversationHistory.push({
                role: 'assistant',
                content: summary,
                timestamp: new Date().toISOString(),
            });

            await writer.write(
                SSEEncoder.encode({
                    type: 'assistant.delta',
                    data: { text: summary },
                })
            );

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
