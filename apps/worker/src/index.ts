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
import { ChatRequestSchema, ConfirmationRequestSchema, deriveSummaryFromEvidence, mergeEvidence, type EvidenceCard, type Run } from '@tracepilot/shared';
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
import {version} from './version.js';
import { executeStep, extractHost, updateContextFromEvidence, type StepContext } from './agent/playbook-steps.js';
import { handlePlaybook } from './agent/playbook.js';
import { generateMarkdownReport } from './agent/report.js';
import { parseTarget } from '@tracepilot/shared';

// Import new agent mode
import { runAgentTurn, runAgentTurnStreaming } from './agent/agent.js';

// Import SSE utilities
import { createSSEStream } from './utils/sse.js';

/**
 * Main Worker entry point
 */

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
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
                response = await handleDeepConfirm(request, env, storage, logger, toolRegistry);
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
            version,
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
        return handlePlaybook(chatRequest, !!wantsStreaming, toolRegistry, env, logger, storage);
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

type CheckJob = NonNullable<Run['asyncJobs']>[string];

function checkIssue(job:CheckJob): EvidenceCard {
    const message = job.error ?? job.skipReason ?? 'Check ' + job.status.replace(/_/g, ' ');
    return {
        id:job.tool + '-' + job.status + '-' + job.startedAt,
        type:'check', observer:'cloudflare-worker', title:job.tool + ' · ' + job.status.replace(/_/g, ' '),
        sources:[],timestamp:job.lastChecked,confidence:'low',
        payload:{toolName:job.tool,status:job.status,error:message},notes:message,
    };
}

/** Start only approved tools. Commit all job handles in one snapshot before polling. */
async function handleDeepConfirm(
    request: Request, env: Env, storage: KVStorage, logger: Logger, toolRegistry: ToolRegistry
): Promise<Response> {
    try {
        const confirmRequest = ConfirmationRequestSchema.parse(await request.json());
        const selected = [...new Set(confirmRequest.tools)];
        if (!selected.length || selected.some(tool => {
            const def = toolRegistry.getDefinition(tool);
            return !def || (def.category !== 'deep' && !def.requiresSecret);
        })) {
            return Response.json({error:'Select at least one registered extended check.'},{status:400});
        }
        const run = await storage.getRun(confirmRequest.runId);
        if (!run) return Response.json({error:'Run not found'},{status:404});
        if (!confirmRequest.confirmed) return Response.json({success:true,cancelled:true});
        const target = run.target ?? parseTarget(run.symptom);
        if (!target) return Response.json({error:'This run has no target. Start a new check.'},{status:400});
        const validation = validateTarget(target);
        if (!validation.valid) return Response.json({error:validation.error},{status:403});
        run.target = target;
        const context:StepContext = {target,host:extractHost(target)};
        for (const card of run.evidence) updateContextFromEvidence(card,context);
        const startedAt = new Date().toISOString();
        const jobs:Record<string,CheckJob> = {};
        const confirmed = run.confirmedTools ??= {};
        const results = await Promise.all(selected.map(async toolName => {
            const def = toolRegistry.getDefinition(toolName)!;
            const adapter = toolRegistry.getAsyncAdapter(toolName);
            const job: CheckJob = {tool:toolName, target, startedAt, lastChecked:startedAt, attempts:0, status:'pending'};
            jobs[toolName]=job;
            confirmed[toolName]=true;
            const cards: EvidenceCard[] = [];
            const candidates = [{target:adapter ? context.host : target},{target:context.host},{target:context.ip},{asn:context.asn}];
            const input = candidates.find(candidate=>def.inputSchema.safeParse(candidate).success);
            try {
                if (!input || (def.requiresSecret && !env[def.requiresSecret as keyof Env])) {
                    job.status='skipped';
                    job.skipReason = !input ? 'Required address or network information is missing.' : 'Provider access is not configured.';
                } else if (adapter) {
                    const handle = await adapter.start(input,env,logger);
                    if (handle.skipReason) {
                        job.status='skipped';
                        job.skipReason=handle.skipReason;
                    } else if (!handle.host && !handle.measurementId && !handle.jobId) {
                        job.status='failed';
                        job.error='The provider did not return a job identifier.';
                    } else {
                        job.job=handle;
                        job.status='in_progress';
                    }
                } else {
                    const result = await executeStep(toolName,input,{...context},toolRegistry,env,logger,cards);
                    job.status = result.success ? 'completed' : 'failed';
                    if (!result.success) job.error=result.error ?? 'The tool returned no evidence.';
                }
            } catch (error) {
                logger.warn('Extended check failed',{toolName,error:String(error)});
                job.status='failed';
                job.error='The provider could not start this check.';
            }
            job.lastChecked=new Date().toISOString();
            if (job.status==='skipped' || job.status==='failed') cards.push(checkIssue(job));
            return cards;
        }));
        run.asyncJobs = {...run.asyncJobs, ...jobs};
        run.evidence = mergeEvidence(run.evidence, results.flat());
        run.summary=deriveSummaryFromEvidence(run.evidence);
        run.updatedAt=new Date().toISOString();
        await storage.saveRun(run.id,run);
        if (confirmRequest.sessionId) {
            const session=await storage.getSession(confirmRequest.sessionId);
            if (session?.currentRunId===run.id) {
                session.evidence=mergeEvidence(session.evidence,run.evidence);
                session.lastSummary=run.summary;
                await storage.saveSession(session.sessionId,session);
            }
        }
        const progress:Record<string,string>={},toolNotes:Record<string,string>={};
        const skippedTools = [];
        for (const job of Object.values(jobs)) {
            progress[job.tool]=job.status;
            const note=job.error ?? job.skipReason;
            if (note) toolNotes[job.tool]=note;
            if (job.skipReason) skippedTools.push({tool:job.tool,reason:job.skipReason});
        }
        return Response.json({success:true,progress,toolNotes,skippedTools});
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

                        run.evidence.push(checkIssue(updated.job));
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
