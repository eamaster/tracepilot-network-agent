import type { Env } from './env.js';
import { validateEnv } from './env.js';
import { corsMiddleware, addCORSHeaders } from './middleware/cors.js';
import { rateLimitMiddleware } from './middleware/rate-limit.js';
import { Logger, generateRequestId } from './middleware/logging.js';
import { KVStorage } from './storage/kv-storage.js';
import { ToolRegistry } from './tools/registry.js';
import { ChatRequestSchema } from '@tracepilot/shared';
import { z } from 'zod';

// Import tools
import { dnsDohTool } from './tools/dns-doh.js';
import { identityTool } from './tools/identity.js';
import { httpProbeTool } from './tools/http-probe.js';
import { radarTool } from './tools/radar.js';
import { sslLabsTool } from './tools/ssl-labs.js';
import { ripeAtlasTool } from './tools/ripe-atlas.js';

// Import agent
import { runPlaybook, runPlaybookStreaming } from './agent/playbook.js';
import { generateMarkdownReport } from './agent/report.js';

// Import SSE utilities
import { SSEEncoder, createSSEStream } from './utils/sse.js';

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
            sslLabsTool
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
            ripeAtlasTool
        );

        // Route handler
        let response: Response;

        try {
            if (path === '/api/health' && request.method === 'GET') {
                response = await handleHealth(env, logger);
            } else if (path === '/api/chat' && request.method === 'POST') {
                // Rate limit check
                const rateLimitResponse = await rateLimitMiddleware(request, env);
                if (rateLimitResponse) {
                    return rateLimitResponse;
                }

                response = await handleChat(request, env, logger, toolRegistry, storage);
            } else if (path.startsWith('/api/run/') && request.method === 'GET') {
                const runId = path.split('/')[3];
                response = await handleGetRun(runId, storage, logger);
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

            response = new Response(JSON.stringify({ error: 'Internal server error' }), {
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
    const body = await request.json();
    const chatRequest = ChatRequestSchema.parse(body);

    logger.info('Chat request', { symptom: chatRequest.symptom, mode: chatRequest.mode });

    // Detect streaming request
    const url = new URL(request.url);
    const wantsStreaming =
        request.headers.get('Accept')?.includes('text/event-stream') || url.searchParams.get('stream') === '1';

    if (wantsStreaming) {
        return handleChatStreaming(chatRequest, env, logger, toolRegistry, storage);
    } else {
        return handleChatJSON(chatRequest, env, logger, toolRegistry, storage);
    }
}

/**
 * JSON mode (existing behavior)
 */
async function handleChatJSON(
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
        logger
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
 * SSE streaming mode (new)
 */
async function handleChatStreaming(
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
        writer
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
 * GET /api/run/:id
 */
async function handleGetRun(runId: string, storage: KVStorage, logger: Logger): Promise<Response> {
    logger.info('Get run', { runId });

    const run = await storage.getRun(runId);

    if (!run) {
        return new Response(JSON.stringify({ error: 'Run not found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
        });
    }

    return new Response(JSON.stringify(run), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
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

    const markdown = generateMarkdownReport(run);

    return new Response(markdown, {
        status: 200,
        headers: {
            'Content-Type': 'text/markdown',
            'Content-Disposition': `attachment; filename="tracepilot-report-${runId}.md"`,
        },
    });
}
