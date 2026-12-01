import {selectedModels} from './llm/client.js';
import {AiError} from './llm/errors.js';
import {readChat} from './capture/ingest.js';
import type { Env } from './env.js';
import { validateEnv } from './env.js';
import { corsMiddleware, addCORSHeaders } from './middleware/cors.js';
import { rateLimitMiddleware } from './middleware/rate-limit.js';
import { Logger, generateRequestId } from './middleware/logging.js';
import { KVStorage } from './storage/kv-storage.js';
import { ToolRegistry } from './tools/registry.js';
import { ChatRequestSchema, type EvidenceCard } from '@tracepilot/shared';
import { z } from 'zod';
import { validateTarget } from './security/ssrf.js';

// Import tools
import { dnsDohTool } from './tools/dns-doh.js';
import { identityTool } from './tools/identity.js';
import { httpProbeTool } from './tools/http-probe.js';
import { radarTool } from './tools/radar.js';
import { sslLabsTool, startSSLLabsJob, checkSSLLabsStatus } from './tools/ssl-labs.js';
import { ripeAtlasTool, startAtlasMeasurement, checkAtlasStatus } from './tools/ripe-atlas.js';
// New diagnostic tools
import { ripestatTool } from './tools/ripestat.js';
import { rdapTool } from './tools/rdap.js';
import { tcpProbeTool } from './tools/tcp-probe.js';
import { spamhausDropTool, SpamhausDROPToolInputSchema } from './tools/spamhaus-drop.js';
import { urlhausTool } from './tools/urlhaus.js';
import { ctSearchTool } from './tools/ct-search.js';
import { peeringdbTool } from './tools/peeringdb.js';

// Import playbook agent
import { runPlaybook, runPlaybookStreaming } from './agent/playbook.js';
import { generateMarkdownReport } from './agent/report.js';
import { parseTarget } from '@tracepilot/shared';

// Import new agent mode
import { runAgentTurn, runAgentTurnStreaming } from './agent/agent.js';

// Import SSE utilities
import { SSEEncoder, createSSEStream } from './utils/sse.js';

/**
 * Main Worker entry point
 */

export default {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
        // Validate environment
        try {
            validateEnv(env);
        } catch (error) {
            return new Response(JSON.stringify({ error: String(error) }), {
                status: 500,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        // Generate request ID
        const requestId = generateRequestId();
        const logger = new Logger(requestId);

        logger.info('Incoming request', {
            method: request.method,
            url: request.url,
            origin: request.headers.get('Origin'),
        });

        // CORS middleware
        const corsResponse = corsMiddleware(request, env);
        if (corsResponse) {
            return corsResponse;
        }

        // Parse URL
        const url = new URL(request.url);
        const path = url.pathname;

        // Initialize storage and tool registry
        const storage = new KVStorage(env.KV);
        const toolRegistry = new ToolRegistry();

        // Register tools
        toolRegistry.register(
            {
                name: 'dns_doh',
                description: 'Query DNS via Cloudflare and Google DoH',
                category: 'default',
                inputSchema: z.object({ target: z.string() }),
            },
            dnsDohTool
        );

        toolRegistry.register(
            {
                name: 'identity',
                description: 'Get IP/ASN identity from IPInfo, Cymru, and RIPEstat',
                category: 'default',
                inputSchema: z.object({ target: z.string() }),
            },
            identityTool
        );

        toolRegistry.register(
            {
                name: 'http_probe',
                description: 'Probe HTTP/HTTPS connectivity',
                category: 'default',
                inputSchema: z.object({ target: z.string() }),
            },
            httpProbeTool
        );

        toolRegistry.register(
            {
                name: 'radar',
                description: 'Get Cloudflare Radar internet-wide context',
                category: 'default',
                inputSchema: z.object({ target: z.string() }),
                requiresSecret: 'CF_RADAR_TOKEN',
            },
            radarTool
        );

        // Deep async tools - always register, registry handles availability
        toolRegistry.register(
            {
                name: 'ssl_labs',
                description: 'TLS/SSL analysis via SSL Labs API (async, requires confirmation)',
                category: 'deep',
                inputSchema: z.object({ target: z.string() }),
                estimatedDuration: 180000, // ~3 minutes
            },
            sslLabsTool,
            {
                // Async job adapter wrapper
                start: async (input: any, env: Env, logger: Logger) => {
                    return await startSSLLabsJob(input.target, env, logger);
                },
                check: async (jobInfo: any, env: Env, logger: Logger) => {
                    return await checkSSLLabsStatus(jobInfo.host, env, logger);
                },
            }
        );

        toolRegistry.register(
            {
                name: 'ripe_atlas',
                description: 'Distributed network measurements via RIPE Atlas (async, requires confirmation)',
                category: 'deep',
                inputSchema: z.object({
                    target: z.string(),
                    options: z.object({ region: z.string().optional() }).optional(),
                }),
                requiresSecret: 'RIPE_ATLAS_KEY',
                estimatedDuration: 300000, // ~5 minutes
            },
            ripeAtlasTool,
            {
                // Async job adapter wrapper
                start: async (input: any, env: Env, logger: Logger) => {
                    const region = input.options?.region || 'global-lite';
                    return await startAtlasMeasurement(input.target, region, env, logger);
                },
                check: async (jobInfo: any, env: Env, logger: Logger) => {
                    return await checkAtlasStatus(jobInfo.measurementId, env, logger);
                },
            }
        );

        // New diagnostic tools (deep diagnostics)
        toolRegistry.register(
            {
                name: 'ripestat',
                description: 'RIPEstat routing and registry context',
                category: 'deep',
                inputSchema: z.object({ target: z.string() }),
            },
            ripestatTool
        );

        toolRegistry.register(
            {
                name: 'rdap',
                description: 'RDAP registration data (WHOIS replacement)',
                category: 'deep',
                inputSchema: z.object({ target: z.string() }),
            },
            rdapTool
        );

        toolRegistry.register(
            {
                name: 'tcp_probe',
                description: 'TCP port connectivity test',
                category: 'deep',
                inputSchema: z.object({ target: z.string() }),
            },
            tcpProbeTool
        );

        toolRegistry.register(
            {
                name: 'spamhaus_drop',
                description: 'Spamhaus DROP list reputation check',
                category: 'deep',
                inputSchema: SpamhausDROPToolInputSchema, // Imported strict schema
            },
            spamhausDropTool
        );

        toolRegistry.register(
            {
                name: 'urlhaus',
                description: 'URLhaus malicious URL intelligence',
                category: 'deep',
                inputSchema: z.object({ target: z.string() }),
            },
            urlhausTool
        );

        toolRegistry.register(
            {
                name: 'ct_search',
                description: 'Certificate Transparency search',
                category: 'deep',
                inputSchema: z.object({ target: z.string() }),
            },
            ctSearchTool
        );

        toolRegistry.register(
            {
                name: 'peeringdb',
                description: 'PeeringDB network peering information',
                category: 'deep',
                inputSchema: z.object({ asn: z.number() }),
            },
            peeringdbTool
        );

        // Route handler
        let response: Response;

        try {
            // Debug endpoint to check Worker geolocation
            if (path === '/debug' && request.method === 'GET') {
                const cf = (request as any).cf || {};
                response = new Response(JSON.stringify({
                    colo: cf.colo,
                    country: cf.country,
                    city: cf.city,
                    region: cf.region,
                    clientIP: request.headers.get('CF-Connecting-IP'),
                    ray: request.headers.get('CF-Ray'),
                    note: 'Worker location info - compare with browser at cloudflare.com/cdn-cgi/trace'
                }, null, 2), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            } else if ((path === '/api/health'||path === '/health') && request.method === 'GET') {
                response = await handleHealth(env, logger);
            } else if (path === '/api/chat' && request.method === 'POST') {
                // Rate limit check
                const rateLimitResponse = await rateLimitMiddleware(request, env);
                if (rateLimitResponse) {
                    return rateLimitResponse;
                }

                response = await handleChat(request, env, logger, toolRegistry, storage);
            } else if (path === '/api/deep/confirm' && request.method === 'POST') {
                response = await handleDeepConfirm(request, env, storage, logger, toolRegistry, ctx);
            } else if (path === '/api/tools' && request.method === 'GET') {
                response = await handleGetTools(toolRegistry);
            } else if (path.startsWith('/api/run/') && request.method === 'GET') {
                const runId = path.split('/')[3];
                response = await handleGetRun(runId, storage, logger, env, toolRegistry);
            } else if (path.startsWith('/api/report/') && request.method === 'GET') {
                const runId = path.split('/')[3];
                response = await handleGetReport(runId, storage, logger);
            } else {
                response = new Response(JSON.stringify({ error: 'Not found' }), {
                    status: 404,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
        } catch (error) {
            logger.error('Request handler error', { path, error: String(error) });

            response = error instanceof AiError ? Response.json({error:error.message,code:error.code},{status:error.code==='rate_limited'?429:503}) : new Response(JSON.stringify({ error: 'Internal server error' }), {
                status: 500,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        // Add CORS headers to response
        const origin = request.headers.get('Origin');
        const allowedOrigins = env.ALLOWED_ORIGINS.split(',').map((o) => o.trim());

        return addCORSHeaders(response, origin, allowedOrigins);
    },
};

/**
 * GET /api/health
 */
async function handleHealth(env: Env, logger: Logger): Promise<Response> {
    logger.info('Health check');

    return new Response(
        JSON.stringify({
            status: 'ok',
            aiAvailable:typeof env.AI?.run==='function',
            aiModel:selectedModels(env)[0],
            version: '1.0.0',
            mode: 'playbook',
            timestamp: new Date().toISOString(),
        }),
        {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }
    );
}

/**
 * GET /api/tools
 * Returns available diagnostic tools (for UI discovery)
 */
async function handleGetTools(toolRegistry: ToolRegistry): Promise<Response> {
    const tools = toolRegistry.getAllDefinitions().map(def => ({
        name: def.name,
        description: def.description,
        category: def.category,
        requiresSecret: def.requiresSecret,
        estimatedDuration: def.estimatedDuration,
    }));

    return new Response(JSON.stringify({ tools }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

/**
 * POST /api/chat
 */
async function handleChat(
    request: Request,
    env: Env,
    logger: Logger,
    toolRegistry: ToolRegistry,
    storage: KVStorage
): Promise<Response> {
    // Parse request body
    let chatRequest;
    try { chatRequest=await readChat(request); }
    catch(error){return Response.json({error:error instanceof Error?error.message:'Invalid request'},{status:error instanceof RangeError?413:400});}

    logger.info('Chat request', { mode: chatRequest.mode });

    // Detect streaming request
    const url = new URL(request.url);
    const wantsStreaming =
        request.headers.get('Accept')?.includes('text/event-stream') || url.searchParams.get('stream') === '1';

    // Route by mode (discriminated union)
    if (chatRequest.mode === 'playbook') {
        // Existing playbook mode
        if (wantsStreaming) {
            return handlePlaybookStreaming(chatRequest, env, logger, toolRegistry, storage);
        } else {
            return handlePlaybookJSON(chatRequest, env, logger, toolRegistry, storage);
        }
    } else if (chatRequest.mode === 'agent') {
        // New agent mode
        if (wantsStreaming) {
            return handleAgentStreaming(chatRequest, env, logger, toolRegistry, storage);
        } else {
            return handleAgentJSON(chatRequest, env, logger, toolRegistry, storage);
        }
    } else {
        // Fallback for unknown modes
        return new Response(JSON.stringify({ error: 'Invalid mode' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
        });
    }
}

/**
 * Playbook mode - JSON response (existing behavior)
 */
async function handlePlaybookJSON(
    chatRequest: any,
    env: Env,
    logger: Logger,
    toolRegistry: ToolRegistry,
    storage: KVStorage
): Promise<Response> {
    // Run playbook
    const result = await runPlaybook(
        chatRequest.symptom,
        chatRequest.sessionId || 'anonymous',
        toolRegistry,
        env,
        logger, chatRequest.localCapture
    );

    // Save run to storage
    const run = {
        id: result.runId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        symptom: chatRequest.symptom,
        target: result.target, // Store validated target
        mode: chatRequest.mode || 'playbook',
        status: 'completed' as const,
        evidence: result.evidence,
        messages: result.messages.map((m) => ({ ...m, role: 'assistant' as const })),
        toolCalls: result.evidence.map((e) => ({
            tool: e.type,
            timestamp: e.timestamp,
            success: true,
        })),
        summary: result.summary,
    };

    await storage.saveRun(result.runId, run);

    // Seed session for agent mode if sessionId provided
    if (chatRequest.sessionId && chatRequest.sessionId !== 'anonymous') {
        const now = new Date().toISOString();
        const session = {
            sessionId: chatRequest.sessionId,
            createdAt: now,
            updatedAt: now,
            conversationHistory: [
                {
                    role: 'user' as const,
                    content: chatRequest.symptom,
                    timestamp: now,
                },
                {
                    role: 'assistant' as const,
                    content: result.summary ?
                        `Analyzed ${result.target || chatRequest.symptom}. ${result.summary.whatFound.join(' ')}` :
                        'Analysis complete.',
                    timestamp: now,
                },
            ],
            currentRunId: result.runId,
            target: result.target,
            evidence: result.evidence,
        };
        await storage.saveSession(chatRequest.sessionId, session);
        logger.info('Session seeded from playbook', { sessionId: chatRequest.sessionId, runId: result.runId });
    }

    logger.info('Run completed', { runId: result.runId, evidenceCount: result.evidence.length });

    return new Response(
        JSON.stringify({
            runId: result.runId,
            messages: result.messages,
            evidence: result.evidence,
            summary: result.summary,
        }),
        {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }
    );
}

/**
 * Playbook mode - SSE streaming (existing behavior)
 */
async function handlePlaybookStreaming(
    chatRequest: any,
    env: Env,
    logger: Logger,
    toolRegistry: ToolRegistry,
    storage: KVStorage
): Promise<Response> {
    const { readable, writer } = createSSEStream();

    // Run playbook in background and stream events
    runPlaybookStreaming(
        chatRequest.symptom,
        chatRequest.sessionId || 'anonymous',
        toolRegistry,
        env,
        logger,
        storage,
        writer, chatRequest.localCapture
    ).catch((error) => {
        logger.error('Streaming playbook error', { error: String(error) });
        try {
            writer.write(
                SSEEncoder.encode({
                    type: 'error',
                    data: { message: 'Internal error during streaming', code: 'STREAM_ERROR' },
                })
            );
            writer.close();
        } catch (writerError) {
            logger.error('Failed to write error event', { error: String(writerError) });
        }
    });

    return new Response(readable, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
        },
    });
}

/**
 * Agent mode - JSON response
 */
async function handleAgentJSON(
    chatRequest: Extract<z.infer<typeof ChatRequestSchema>, { mode: 'agent' }>,
    env: Env,
    logger: Logger,
    toolRegistry: ToolRegistry,
    storage: KVStorage
): Promise<Response> {
    const result = await runAgentTurn({
        sessionId: chatRequest.sessionId,
        message: chatRequest.message,
        runId: chatRequest.runId,
        confirmedTools: chatRequest.confirmedTools,
        env,
        toolRegistry,
        storage,
        logger,
    });

    return new Response(JSON.stringify(result), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

/**
 * Agent mode - SSE streaming
 */
async function handleAgentStreaming(
    chatRequest: Extract<z.infer<typeof ChatRequestSchema>, { mode: 'agent' }>,
    env: Env,
    logger: Logger,
    toolRegistry: ToolRegistry,
    storage: KVStorage
): Promise<Response> {
    const { readable, writer } = createSSEStream();

    // Run agent turn in background
    (async () => {
        try {
            await runAgentTurnStreaming(
                {
                    sessionId: chatRequest.sessionId,
                    message: chatRequest.message,
                    runId: chatRequest.runId,
                    confirmedTools: chatRequest.confirmedTools,
                    env,
                    toolRegistry,
                    storage,
                    logger,
                },
                writer
            );
        } catch (error) {
            logger.error('Agent streaming failed', { error: String(error) });
            await writer.close();
        }
    })();

    return new Response(readable, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
        },
    });
}

/**
 * POST /api/deep/confirm
 * 
 * v6 Fast Confirm Pattern:
 * 1. Initialize all selected tools in run.asyncJobs with status='pending' immediately
 * 2. Return response quickly (before long tool work completes)
 * 3. Use ctx.waitUntil() for background tool execution
 */
async function handleDeepConfirm(
    request: Request,
    env: Env,
    storage: KVStorage,
    logger: Logger,
    toolRegistry: ToolRegistry,
    ctx: ExecutionContext
): Promise<Response> {
    try {
        const body = await request.json() as any;

        // Log raw body to diagnose array vs object issue
        logger.info('Deep confirm raw body', {
            body,
            toolsType: Array.isArray(body.tools) ? 'array' : typeof body.tools,
            toolsValue: body.tools
        });

        const confirmRequest = z
            .object({
                runId: z.string(),
                sessionId: z.string().optional(),
                confirmed: z.boolean(),
                tools: z.array(z.string()),
            })
            .parse(body);

        logger.info('Deep tools confirm request', {
            runId: confirmRequest.runId,
            sessionId: confirmRequest.sessionId,
            confirmed: confirmRequest.confirmed,
            tools: confirmRequest.tools,
        });

        const run = await storage.getRun(confirmRequest.runId);

        if (!run) {
            return new Response(JSON.stringify({ error: 'Run not found' }), {
                status: 404,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        // Log run state for debugging
        logger.info('Deep confirm run state', {
            runId: confirmRequest.runId,
            hasTarget: !!run.target,
            symptom: run.symptom,
            runKeys: Object.keys(run),
        });

        // Target repair: If run.target is missing, try to derive it from run.symptom
        if (!run.target) {
            logger.warn('Run missing target, attempting repair from symptom', {
                runId: confirmRequest.runId,
                symptom: run.symptom,
            });

            if (!run.symptom) {
                return new Response(
                    JSON.stringify({
                        error: 'Run has no validated target (cannot start deep tools)',
                        details: 'run.target is missing and run.symptom is not available for repair',
                    }),
                    {
                        status: 400,
                        headers: { 'Content-Type': 'application/json' },
                    }
                );
            }

            // Use parseTarget (statically imported at top of file)
            const sanitized = run.symptom.trim();
            const derivedTarget = parseTarget(sanitized);

            if (!derivedTarget) {
                return new Response(
                    JSON.stringify({
                        error: 'Run has no validated target (cannot start deep tools)',
                        details: `Could not parse target from run.symptom: "${run.symptom}"`,
                    }),
                    {
                        status: 400,
                        headers: { 'Content-Type': 'application/json' },
                    }
                );
            }

            // Validate derived target with SSRF rules
            const validation = validateTarget(derivedTarget);
            if (!validation.valid) {
                return new Response(
                    JSON.stringify({
                        error: 'Run has no validated target (cannot start deep tools)',
                        details: `Derived target from symptom failed SSRF validation: ${validation.error}`,
                    }),
                    {
                        status: 400,
                        headers: { 'Content-Type': 'application/json' },
                    }
                );
            }

            // Repair successful: update run.target and persist
            run.target = derivedTarget;
            await storage.saveRun(confirmRequest.runId, run);
            logger.info('Target repaired successfully', {
                runId: confirmRequest.runId,
                repairedTarget: derivedTarget,
            });
        }

        // At this point, run.target must exist (either from original run or repaired)
        if (!run.target) {
            logger.error('Run target missing after repair attempt', { runId: confirmRequest.runId });
            return new Response(
                JSON.stringify({ error: 'Internal error: run target missing after validation' }),
                { status: 500, headers: { 'Content-Type': 'application/json' } }
            );
        }

        if (!confirmRequest.confirmed) {
            logger.info('User cancelled deep tools', { runId: confirmRequest.runId, tools: confirmRequest.tools });
            return new Response(JSON.stringify({ success: true, cancelled: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        // Re-validate SSRF before starting deep tools
        const validation = validateTarget(run.target);
        if (!validation.valid) {
            logger.warn('SSRF validation failed for deep tool start', {
                runId: confirmRequest.runId,
                target: run.target,
                error: validation.error,
            });
            return new Response(
                JSON.stringify({ error: `Target blocked by SSRF protection: ${validation.error}` }),
                {
                    status: 403,
                    headers: { 'Content-Type': 'application/json' },
                }
            );
        }

        // Import shared execution utilities
        const { executeStep, extractHost, deriveSummaryFromEvidence } = await import('./agent/playbook-steps.js');
        type StepContext = import('./agent/playbook-steps.js').StepContext;

        // Initialize context from existing evidence
        const context: StepContext = {
            target: run.target,
            host: extractHost(run.target),
        };

        // Extract IP and ASN from existing evidence for prerequisite tools
        const dnsEvidence = run.evidence.find((e) => e.type === 'dns');
        if (dnsEvidence) {
            const firstARecord = (dnsEvidence.payload as any)?.records?.find((r: any) => r.type === 'A');
            if (firstARecord) {
                context.ip = firstARecord.value;
            }
        }

        const identityEvidence = run.evidence.find((e) => e.type === 'identity');
        if (identityEvidence) {
            const payload = identityEvidence.payload as any;
            if (payload.asn) {
                context.asn = typeof payload.asn === 'object' ? payload.asn.number : payload.asn;
            }
        }

        // Initialize tracking
        run.confirmedTools = run.confirmedTools || {};
        // CRITICAL: Clear stale asyncJobs from previous deep runs
        // Only keep jobs that are in the current selected tool list
        run.asyncJobs = run.asyncJobs || {};
        const currentTools = new Set(confirmRequest.tools);
        for (const toolName of Object.keys(run.asyncJobs)) {
            if (!currentTools.has(toolName)) {
                delete run.asyncJobs[toolName];
            }
        }

        const whatChecked: string[] = [];
        const skippedTools: Array<{ tool: string; reason: string }> = [];
        const asyncStarts: Array<{ toolName: string; validInput: any; adapter: any }> = [];

        // UNIFIED STATUS REPORTING: Initialize asyncJobs for ALL selected tools
        // This makes run.asyncJobs the authoritative status map for frontend

        // v6: Initialize logEvents array
        if (!run.logEvents) run.logEvents = [];

        // Emit deep confirm started event
        run.logEvents.push({
            timestamp: new Date().toISOString(),
            status: 'started',
            message: `Deep diagnostics started with ${confirmRequest.tools.length} tool(s): ${confirmRequest.tools.join(', ')}`
        });

        for (const toolName of confirmRequest.tools) {
            run.asyncJobs[toolName] = {
                tool: toolName,
                status: 'pending',
                attempts: 0,
                startedAt: new Date().toISOString(),
                lastChecked: new Date().toISOString(),
                target: run.target || '',
                input: undefined,
            };

            // Emit tool pending event
            run.logEvents.push({
                timestamp: new Date().toISOString(),
                toolName,
                status: 'pending',
                message: `${toolName} queued for execution`
            });
        }

        // Process each tool using ToolRegistry (no hardcoded lists)
        for (const toolName of confirmRequest.tools) {
            run.confirmedTools[toolName] = true;

            try {
                // Get tool definition from registry
                const toolDef = toolRegistry.getDefinition(toolName);
                if (!toolDef) {
                    logger.warn(`Unknown tool: ${toolName}`, { runId: confirmRequest.runId });
                    continue;
                }

                // Verify it's a deep tool
                if (toolDef.category !== 'deep') {
                    logger.warn(`Tool ${toolName} is not a deep tool`, { runId: confirmRequest.runId });
                    continue;
                }

                // Try multiple candidate inputs (schema-driven, not tool-name-driven)
                const candidateInputs = [
                    { target: run.target },
                    { target: context.host },
                    { target: context.ip },
                    ...(context.asn ? [{ asn: context.asn }] : []),
                ];

                let validInput: any = null;
                for (const candidate of candidateInputs) {
                    const result = toolDef.inputSchema.safeParse(candidate);
                    if (result.success) {
                        validInput = candidate;
                        break;
                    }
                }

                if (!validInput) {
                    logger.warn(`Cannot satisfy input schema for ${toolName}`, {
                        runId: confirmRequest.runId,
                        triedInputs: candidateInputs.length,
                    });
                    skippedTools.push({
                        tool: toolName,
                        reason: 'Cannot derive valid input from run state',
                    });
                    continue;
                }

                // CHECK FOR REQUIRED SECRETS (data-driven from tool metadata)
                if (toolDef.requiresSecret) {
                    const secretKey = toolDef.requiresSecret;
                    if (!env[secretKey as keyof Env]) {
                        logger.warn(`Tool ${toolName} requires secret ${secretKey} which is not configured`, {
                            runId: confirmRequest.runId
                        });

                        // Update asyncJobs status to skipped
                        (run.asyncJobs[toolName] as any).status = 'skipped';
                        (run.asyncJobs[toolName] as any).skipReason = `Secret ${secretKey} not configured`;

                        // Create low-confidence evidence
                        const skipEvidence: EvidenceCard = {
                            id: `${toolName}-skipped-${Date.now()}`,
                            observer: 'cloudflare-worker',
                            type: 'reputation',
                            title: `${toolName} Skipped`,
                            sources: [],
                            timestamp: new Date().toISOString(),
                            payload: { reason: `Missing secret: ${toolDef.requiresSecret}` },
                            confidence: 'low',
                            notes: `This check requires ${toolDef.requiresSecret} configuration`
                        };
                        run.evidence.push(skipEvidence);

                        skippedTools.push({
                            tool: toolName,
                            reason: `Secret ${secretKey} not configured`
                        });
                        continue; // Skip this tool entirely
                    }
                }

                // Check if tool has async adapter
                const asyncAdapter = toolRegistry.getAsyncAdapter(toolName);

                if (asyncAdapter) {
                    // Start async job (will be awaited concurrently below)
                    logger.info(`Queueing async job for ${toolName}`, { runId: confirmRequest.runId });

                    asyncStarts.push({
                        toolName,
                        validInput,
                        adapter: asyncAdapter
                    });
                } else {
                    // Execute immediately
                    const result = await executeStep(toolName, validInput, context, toolRegistry, env, logger, run.evidence, whatChecked);

                    if (result.success) {
                        // Update asyncJobs status to completed
                        run.asyncJobs[toolName].status = 'completed';
                        run.asyncJobs[toolName].input = validInput;
                        logger.info(`Immediate deep tool completed: ${toolName}`, { runId: confirmRequest.runId });
                    } else {
                        // Update asyncJobs status to failed
                        run.asyncJobs[toolName].status = 'failed';
                        (run.asyncJobs[toolName] as any).error = result.error || 'Tool execution failed';
                        run.asyncJobs[toolName].input = validInput;

                        // CREATE LOW-CONFIDENCE EVIDENCE FOR FAILED IMMEDIATE TOOLS
                        const failureEvidence: EvidenceCard = {
                            id: `${toolName}-failed-${Date.now()}`,
                            observer: 'cloudflare-worker',
                            type: 'reputation', // Generic fallback type
                            title: `${toolName} Check Failed`,
                            sources: [],
                            timestamp: new Date().toISOString(),
                            payload: { error: result.error || 'Tool execution failed' },
                            confidence: 'low',
                            notes: result.error || 'This check could not be completed'
                        };
                        run.evidence.push(failureEvidence);
                        logger.warn(`Immediate deep tool failed: ${toolName}`, { error: result.error });
                    }
                }
            } catch (error) {
                logger.error(`Failed to execute ${toolName}`, { error: String(error), runId: confirmRequest.runId });

                // If it was supposed to be async, mark as failed
                if (toolRegistry.hasAsyncAdapter(toolName)) {
                    run.asyncJobs[toolName] = {
                        tool: toolName,
                        attempts: 0,
                        lastChecked: new Date().toISOString(),
                        status: 'failed',
                        startedAt: new Date().toISOString(),
                        target: run.target,
                    };
                }
            }
        }

        // START ALL ASYNC JOBS CONCURRENTLY (non-blocking pattern)
        if (asyncStarts.length > 0) {
            logger.info(`Starting ${asyncStarts.length} async jobs concurrently`, { runId: confirmRequest.runId });

            // v6: Use ctx.waitUntil for background job execution - return response immediately
            // Jobs will start in background after response is sent
            const backgroundWork = async () => {
                const startPromises = asyncStarts.map(async ({ toolName, validInput, adapter }) => {
                    try {
                        // Add upstream timeout to prevent hanging (15s max per start call)
                        const startTimeout = 15000;
                        const timeoutPromise = new Promise((_, reject) =>
                            setTimeout(() => reject(new Error('Start timeout')), startTimeout)
                        );

                        const jobInfo = await Promise.race([
                            adapter.start(validInput, env, logger),
                            timeoutPromise
                        ]) as any;

                        // Update job with actual job info - status moves to in_progress
                        const currentRun = await storage.getRun(confirmRequest.runId);
                        if (currentRun && currentRun.asyncJobs && currentRun.asyncJobs[toolName]) {
                            currentRun.asyncJobs[toolName] = {
                                ...currentRun.asyncJobs[toolName],
                                status: 'in_progress',
                                job: jobInfo,
                                lastChecked: new Date().toISOString(),
                            };
                            currentRun.updatedAt = new Date().toISOString();
                            await storage.saveRun(confirmRequest.runId, currentRun);
                            logger.info(`Async job started (background): ${toolName}`, { runId: confirmRequest.runId });
                        }
                    } catch (error) {
                        // Start failed - update job status to failed
                        logger.error(`Failed to start async job (background): ${toolName}`, { error: String(error) });

                        const currentRun = await storage.getRun(confirmRequest.runId);
                        if (currentRun && currentRun.asyncJobs) {
                            currentRun.asyncJobs[toolName] = {
                                ...currentRun.asyncJobs[toolName],
                                status: 'failed',
                                error: String(error),
                                lastChecked: new Date().toISOString(),
                            } as any;
                            currentRun.updatedAt = new Date().toISOString();
                            await storage.saveRun(confirmRequest.runId, currentRun);
                        }
                    }
                });

                await Promise.allSettled(startPromises);
                logger.info('All background job starts completed', { runId: confirmRequest.runId });
            };

            // Use ctx.waitUntil for background execution
            ctx.waitUntil(backgroundWork());
        }

        // Recompute summary using evidence-driven approach
        run.summary = deriveSummaryFromEvidence(run.evidence);
        logger.info('Summary recomputed after deep confirm', {
            runId: confirmRequest.runId,
            evidenceCount: run.evidence.length,
        });

        run.updatedAt = new Date().toISOString();
        await storage.saveRun(confirmRequest.runId, run);

        // Sync session with deep confirm results (if sessionId provided)
        if (confirmRequest.sessionId) {
            const session = await storage.getSession(confirmRequest.sessionId);
            if (session) {
                logger.info('Syncing session with deep confirm results', {
                    sessionId: confirmRequest.sessionId,
                    runId: confirmRequest.runId
                });

                session.currentRunId = run.id;
                session.target = run.target;

                // Merge evidence using same helper as agent.ts
                // (Inline implementation to avoid circular dependency)
                const merged = [...session.evidence];
                const seen = new Set(session.evidence.map(e => e.id || `${e.type}:${e.title}:${e.timestamp}`));
                for (const evidence of run.evidence) {
                    const key = evidence.id || `${evidence.type}:${evidence.title}:${evidence.timestamp}`;
                    if (!seen.has(key)) {
                        merged.push(evidence);
                        seen.add(key);
                    }
                }
                session.evidence = merged;

                await storage.saveSession(confirmRequest.sessionId, session);
                logger.info('Session synced with deep confirm', {
                    sessionId: confirmRequest.sessionId,
                    evidenceCount: session.evidence.length
                });
            }
        }

        logger.info('Deep tools processed', {
            runId: confirmRequest.runId,
            asyncJobs: Object.keys(run.asyncJobs),
            skippedTools: skippedTools.map(s => s.tool),
        });

        // Generate progress map from asyncJobs (single source of truth)
        const progress: Record<string, string> = {};
        const toolNotes: Record<string, string> = {};

        for (const [toolName, job] of Object.entries(run.asyncJobs)) {
            progress[toolName] = job.status;

            // Add notes for failed/skipped tools
            const jobAny = job as any;
            if (job.status === 'failed' && jobAny.error) {
                toolNotes[toolName] = jobAny.error;
            } else if (jobAny.status === 'skipped' && jobAny.skipReason) {
                toolNotes[toolName] = jobAny.skipReason;
            }
        }

        return new Response(
            JSON.stringify({
                success: true,
                progress, // Derived from asyncJobs statuses
                toolNotes, // Error/skip reasons
                skippedTools, // Legacy for compatibility
            }),
            {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }
        );
    } catch (error) {
        // Check if it's a Zod validation error
        if (error instanceof z.ZodError) {
            logger.error('Deep confirm validation error', {
                error: JSON.stringify(error.errors),
                issues: error.issues.map(i => ({ path: i.path, message: i.message }))
            });
            return new Response(
                JSON.stringify({
                    error: 'Invalid request format',
                    details: error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join('; ')
                }),
                {
                    status: 400,
                    headers: { 'Content-Type': 'application/json' },
                }
            );
        }

        logger.error('Deep confirm error', { error: String(error), stack: error instanceof Error ? error.stack : undefined });
        return new Response(
            JSON.stringify({ error: 'Failed to process confirmation', details: String(error) }),
            {
                status: 500,
                headers: { 'Content-Type': 'application/json' },
            }
        );
    }
}

/**
 * GET /api/run/:id
 */
async function handleGetRun(runId: string, storage: KVStorage, logger: Logger, env: Env, toolRegistry: ToolRegistry): Promise<Response> {
    logger.info('Get run', { runId });

    const run = await storage.getRun(runId);

    if (!run) {
        return new Response(JSON.stringify({ error: 'Run not found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
        });
    }

    // Check for pending async jobs and poll them
    if (run.asyncJobs) {
        let evidenceAdded = false;
        let jobStatusChanged = false;

        for (const [toolName, job] of Object.entries(run.asyncJobs)) {
            if (job.status === 'pending' || job.status === 'in_progress') {
                // Perform ONE status check per poll request using ToolRegistry
                const updated = await checkAsyncJobStatus(toolName, job, env, logger, toolRegistry);

                if (updated.status !== job.status || updated.evidence) {
                    run.asyncJobs[toolName] = updated.job;
                    run.updatedAt = new Date().toISOString();
                    jobStatusChanged = true;

                    // CRITICAL: Create evidence on transition to failed/timed_out/skipped
                    if (updated.status === 'failed' || updated.status === 'timed_out' || updated.status === 'skipped') {
                        const statusLabel = updated.status === 'timed_out' ? 'Timed Out'
                            : updated.status === 'skipped' ? 'Skipped' : 'Failed';

                        const failureEvidence: EvidenceCard = {
                            id: `${toolName}-${updated.status}-${Date.now()}`,
                            observer: 'cloudflare-worker',
                            type: 'reputation', // Generic fallback
                            title: `${toolName} ${statusLabel}`,
                            sources: [],
                            timestamp: new Date().toISOString(),
                            payload: {
                                toolName,
                                status: updated.status,
                                error: (updated.job as any).error || (updated.job as any).skipReason || 'No details'
                            },
                            confidence: 'low',
                            notes: (updated.job as any).error || (updated.job as any).skipReason || `Check ${updated.status.replace('_', ' ')}`
                        };

                        run.evidence.push(failureEvidence);
                        evidenceAdded = true;

                        // v6: Emit log event for terminal status
                        if (!run.logEvents) run.logEvents = [];
                        run.logEvents.push({
                            timestamp: new Date().toISOString(),
                            toolName,
                            status: updated.status,
                            message: `${toolName} ${statusLabel.toLowerCase()}: ${(updated.job as any).error || (updated.job as any).skipReason || 'Check details'}`
                        });

                        logger.info(`Created evidence for ${updated.status} job`, {
                            runId: run.id,
                            toolName
                        });
                    } else if (updated.status === 'completed') {
                        // v6: Emit log event for successful completion
                        if (!run.logEvents) run.logEvents = [];
                        run.logEvents.push({
                            timestamp: new Date().toISOString(),
                            toolName,
                            status: 'completed',
                            message: `${toolName} completed successfully`
                        });
                    }

                    // If completed, add evidence to run
                    if (updated.evidence) {
                        run.evidence.push(updated.evidence);
                        evidenceAdded = true;
                    }
                }
            }
        }

        // Recompute summary if new evidence was added
        if (evidenceAdded) {
            const { deriveSummaryFromEvidence } = await import('./agent/playbook-steps.js');
            run.summary = deriveSummaryFromEvidence(run.evidence);
            logger.info('Summary recomputed after async job completion', {
                runId,
                evidenceCount: run.evidence.length,
            });
        }

        // Save if anything changed
        if (evidenceAdded || jobStatusChanged) {
            await storage.saveRun(runId, run);
        }
    }

    return new Response(JSON.stringify(run), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

/**
 * Check async job status using ToolRegistry adapters (no tool-specific branching)
 * Uses elapsed-time based timeout derived from tool metadata
 */
async function checkAsyncJobStatus(
    toolName: string,
    job: any,
    env: Env,
    logger: Logger,
    toolRegistry: ToolRegistry
): Promise<{ job: any; status: string; evidence?: any }> {
    const now = new Date();
    const elapsed = now.getTime() - new Date(job.startedAt).getTime();

    // Get tool metadata for timeout calculation
    const toolDef = toolRegistry.getDefinition(toolName);
    // estimatedDuration is in MILLISECONDS per schema spec (packages/shared/src/schemas/tool.ts:L50)
    const estimatedMs = toolDef?.estimatedDuration ?? 30000; // Default 30s
    const timeoutMs = estimatedMs * 2; // 2x buffer factor

    // Timeout check (elapsed-time based, not attempt-based)
    if (elapsed > timeoutMs) {
        logger.warn('Async job timed out', {
            toolName,
            attempts: job.attempts,
            elapsed,
            estimatedMs,
            timeoutMs
        });
        return {
            job: {
                ...job,
                status: 'timed_out',
                lastChecked: now.toISOString(),
            },
            status: 'timed_out',
        };
    }

    logger.info('Checking async job status', { toolName, attempts: job.attempts });

    // Get adapter from ToolRegistry
    const adapter = toolRegistry.getAsyncAdapter(toolName);
    if (!adapter) {
        logger.error(`No async adapter found for tool: ${toolName}`);
        return {
            job: {
                ...job,
                status: 'failed',
                lastChecked: now.toISOString(),
            },
            status: 'failed',
        };
    }

    // Check status using adapter
    try {
        const status = await adapter.check(job.job || job, env, logger);

        if (status.status === 'completed' && status.evidence) {
            logger.info('Async job completed', { toolName, attempts: job.attempts });
            return {
                job: {
                    ...job,
                    status: 'completed',
                    lastChecked: now.toISOString(),
                    attempts: job.attempts + 1,
                },
                status: 'completed',
                evidence: status.evidence,
            };
        } else if (status.status === 'failed') {
            logger.warn('Async job failed', { toolName });
            return {
                job: {
                    ...job,
                    status: 'failed',
                    lastChecked: now.toISOString(),
                    attempts: job.attempts + 1,
                },
                status: 'failed',
            };
        } else {
            // Still in progress
            return {
                job: {
                    ...job,
                    status: 'in_progress',
                    lastChecked: now.toISOString(),
                    attempts: job.attempts + 1,
                },
                status: 'in_progress',
            };
        }
    } catch (error) {
        // Import ToolTransientError check
        const { ToolTransientError, isTransientError } = await import('./utils/boundedFetch.js');

        // Handle transient errors: keep job in_progress (allow retry on next poll)
        if (error instanceof ToolTransientError || isTransientError(error)) {
            logger.warn('Async job check hit transient error, keeping in_progress', {
                toolName,
                error: String(error),
                attempts: job.attempts,
                transientStatus: error instanceof ToolTransientError ? error.status : undefined
            });
            return {
                job: {
                    ...job,
                    status: 'in_progress',
                    lastChecked: now.toISOString(),
                    lastError: error instanceof Error ? error.message : String(error),
                    attempts: job.attempts + 1,
                },
                status: 'in_progress',
            };
        }

        // Non-transient error: hard fail
        logger.error('Async job check failed with non-transient error', { toolName, error: String(error) });
        return {
            job: {
                ...job,
                status: 'failed',
                lastChecked: now.toISOString(),
                error: error instanceof Error ? error.message : String(error),
                attempts: job.attempts + 1,
            },
            status: 'failed',
        };
    }
}


/**
 * GET /api/report/:id
 */
async function handleGetReport(runId: string, storage: KVStorage, logger: Logger): Promise<Response> {
    logger.info('Get report', { runId });

    const run = await storage.getRun(runId);

    if (!run) {
        return new Response(JSON.stringify({ error: 'Run not found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
        });
    }

    try {
        const markdown = generateMarkdownReport(run);

        return new Response(markdown, {
            status: 200,
            headers: {
                'Content-Type': 'text/markdown',
                'Content-Disposition': `attachment; filename="tracepilot-report-${runId}.md"`,
            },
        });
    } catch (err) {
        const errorMessage = err instanceof Error ? err.message : 'Unknown error';
        logger.error('Report generation failed', { runId, error: errorMessage });
        return new Response(JSON.stringify({ error: `Report generation failed: ${errorMessage}` }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
        });
    }
}
