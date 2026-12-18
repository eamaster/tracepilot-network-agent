import {
    deriveSummaryFromEvidence,
    parseTarget,
    type ChatRequest,
    type ChatEvent,
    type ChatResponse,
    type EvidenceCard,
    type Run,
} from '@tracepilot/shared';
import { summarizeCapture } from '../capture/ingest.js';
import type { Env } from '../env.js';
import type { Logger } from '../middleware/logging.js';
import type { KVStorage } from '../storage/kv-storage.js';
import type { ToolRegistry } from '../tools/registry.js';
import { validateTarget } from '../security/ssrf.js';
import { sanitizeInput, detectSecretInInput } from '../security/validation.js';
import { SSEEncoder, createSSEStream } from '../utils/sse.js';
import { executeStep, type StepContext, extractHost } from './playbook-steps.js';

type PlaybookRequest = Extract<ChatRequest, { mode: 'playbook' }>;

export async function handlePlaybook(
    request: PlaybookRequest,
    streaming: boolean,
    registry: ToolRegistry,
    env: Env,
    logger: Logger,
    storage: KVStorage,
) {
    const symptom = sanitizeInput(request.symptom);
    const target = parseTarget(symptom);
    if (detectSecretInInput(symptom).detected)
        return Response.json({ error: 'Remove tokens or API keys before running a check.' }, { status: 400 });
    if (!target)
        return Response.json(
            { error: 'Enter a public hostname, IPv4 address or HTTP(S) URL without credentials.' },
            { status: 400 },
        );
    const validation = validateTarget(target);
    if (!validation.valid) return Response.json({ error: validation.error }, { status: 400 });

    const stream = streaming ? createSSEStream() : undefined;
    const emit = (event: ChatEvent) => stream?.writer.write(SSEEncoder.encode(event));
    async function run(target: string): Promise<ChatResponse> {
        const runId = 'run_' + crypto.randomUUID();
        const createdAt = new Date().toISOString();
        const host = extractHost(target);
        const literal = /^\d+(?:\.\d+){3}$/.test(host);
        const context: StepContext = { target, host, ip: literal ? host : undefined };
        const messages: Run['messages'] = [],
            toolCalls: Run['toolCalls'] = [];
        await emit({ type: 'run.started', data: { runId } });
        async function step(tool: string, target: string) {
            const cards: EvidenceCard[] = [];
            await emit({ type: 'tool.started', data: { tool, target } });
            const result = await executeStep(tool, { target }, context, registry, env, logger, cards);
            const timestamp = new Date().toISOString();
            toolCalls.push({ tool, success: result.success, timestamp });
            if (cards.length) await emit({ type: 'tool.result', data: { evidence: cards[0] } });
            const content =
                cards[0]?.title ?? tool + ' unavailable. ' + (result.error ?? 'No result returned.');
            messages.push({ role: 'assistant', content, timestamp });
            await emit({ type: 'assistant.delta', data: { text: content } });
            return cards;
        }

        // The identity lookup alone depends on DNS. Stream in completion order but
        // keep the stored evidence in the same order regardless of provider latency.
        async function addressChecks() {
            const cards = literal ? [] : await step('dns_doh', host);
            if (context.ip && validateTarget(context.ip).valid)
                cards.push(...(await step('identity', context.ip)));
            return cards;
        }
        const evidence = (
            await Promise.all([
                addressChecks(),
                step('http_probe', target),
                literal ? [] : step('radar', host),
            ])
        ).flat();
        if (request.localCapture) {
            const cards = await summarizeCapture(target, evidence, request.localCapture, env, logger);
            evidence.push(...cards);
            for (const card of cards) await emit({ type: 'tool.result', data: { evidence: card } });
        }
        const summary = deriveSummaryFromEvidence(evidence);
        const updatedAt = new Date().toISOString();
        await storage.saveRun(runId, {
            id: runId,
            createdAt,
            updatedAt,
            symptom,
            target,
            mode: 'playbook',
            status: 'completed',
            evidence,
            messages,
            toolCalls,
            summary,
        });
        const { sessionId } = request;
        if (sessionId && sessionId !== 'anonymous') {
            await storage.saveSession(sessionId, {
                sessionId,
                createdAt,
                updatedAt,
                currentRunId: runId,
                target,
                evidence,
                lastSummary: summary,
                conversationHistory: [
                    { role: 'user', content: symptom, timestamp: createdAt },
                    { role: 'assistant', content: summary.whatFound.join('. '), timestamp: updatedAt },
                ],
            });
        }
        await emit({ type: 'agent.summary', data: summary });
        return { runId, target, messages, evidence, summary };
    }
    if (!stream) return Response.json(await run(target));
    void run(target)
        .catch(async (error) => {
            logger.error('Streaming playbook error', { error: String(error) });
            await emit({
                type: 'error',
                data: { message: 'Could not finish the diagnostic. Please retry.', code: 'STREAM_ERROR' },
            });
        })
        .finally(() => stream.writer.close())
        .catch(() => logger.warn('Diagnostic stream disconnected'));
    return new Response(stream.readable, {
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' },
    });
}
