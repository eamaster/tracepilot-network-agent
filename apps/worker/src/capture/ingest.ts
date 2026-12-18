import { targetURL } from '@tracepilot/shared';
import { callLLMSynthesis } from '../llm/client.js';
import type { Env } from '../env.js';
import type { Logger } from '../middleware/logging.js';
import {
    ChatRequestSchema,
    DIAGNOSTICS as C,
    parseTarget,
    type LocalCaptureSummary,
    type EvidenceCard,
} from '@tracepilot/shared';
import { compareCapture } from '../agent/divergence.js';

export async function readChat(request: Request) {
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
        throw new Error('Expected application/json');
    const reader = request.body?.getReader();
    if (!reader) throw new Error('Empty request');
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
    let text = '',
        size = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > C.maxBytes) {
                await reader.cancel();
                throw new RangeError('Request exceeds size limit');
            }
            text += decoder.decode(value, { stream: true });
        }
    } finally {
        reader.releaseLock();
    }
    const chat = ChatRequestSchema.parse(JSON.parse(text + decoder.decode()));
    if (chat.mode === 'playbook' && chat.localCapture?.targetFilter) {
        const target = parseTarget(chat.symptom) ?? '';
        const host = targetURL(target).hostname;
        if (
            host.replace(/^\[|\]$/g, '').toLowerCase() !==
            chat.localCapture.targetFilter.toLowerCase().replace(/\.$/, '')
        )
            throw new Error('Capture target differs from run target');
    }
    return chat;
}
export function captureCards(
    target: string,
    evidence: EvidenceCard[],
    capture: LocalCaptureSummary,
): EvidenceCard[] {
    const comparison = compareCapture(target, evidence, capture);
    const source = { provider: 'TShark', queriedAt: capture.timeWindow.endIso };
    const base = {
        observer: 'local-capture' as const,
        observerLabel: capture.observationPoint,
        sources: [source],
        confidence: 'med' as const,
    };
    const cards: EvidenceCard[] = capture.findings.map((finding, i) => ({
        ...base,
        id: 'packet-' + i,
        type: 'packet',
        title: finding.summaryText,
        timestamp: finding.timestampIso,
        payload: { finding, frameNumbers: finding.frameNumbers, timeWindow: capture.timeWindow },
    }));
    cards.push({
        ...base,
        id: 'comparison',
        type: 'comparison',
        title: 'External and local observations',
        timestamp: source.queriedAt,
        payload: { ...comparison, timeWindow: capture.timeWindow },
    });
    return cards;
}

export async function summarizeCapture(
    target: string,
    evidence: EvidenceCard[],
    capture: LocalCaptureSummary,
    env: Env,
    logger: Logger,
) {
    const cards = captureCards(target, evidence, capture);
    const comparison = cards[cards.length - 1];
    if (env.AI) {
        try {
            comparison.notes = await callLLMSynthesis({
                messages: [
                    {
                        role: 'user',
                        content:
                            'Explain the comparison for ' +
                            target +
                            '. Keep the deterministic conclusion and cite its frame numbers.',
                    },
                ],
                evidence: [
                    comparison,
                    ...cards.filter(
                        (c) =>
                            c.type === 'packet' &&
                            c.payload.frameNumbers.some((n: number) =>
                                comparison.payload.frameNumbers.includes(n),
                            ),
                    ),
                    ...evidence,
                ],
                env,
                logger,
            });
        } catch {
            logger.warn('Capture explanation unavailable. Keeping deterministic comparison.');
        }
    }
    return cards;
}
