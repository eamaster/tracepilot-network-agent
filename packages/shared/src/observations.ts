import { DIAGNOSTICS } from './config.js';
import type { EvidenceCard } from './schemas/evidence.js';

export function httpFinding(payload: EvidenceCard['payload']) {
    return typeof payload.status === 'number' && payload.status >= 100
        ? 'Cloudflare Worker received HTTP ' + payload.status
        : 'Cloudflare Worker: ' + DIAGNOSTICS.noHttp + (payload.error ? ' (' + payload.error + ')' : '');
}
export function observerOf(card: EvidenceCard) {
    return card.observer ?? (['dns', 'http'].includes(card.type) ? 'cloudflare-worker' : 'external-provider');
}

export function mergeEvidence(current: EvidenceCard[], incoming: EvidenceCard[]) {
    const byId = new Map(current.map((card) => [card.id, card]));
    for (const card of incoming) byId.set(card.id, card);
    return [...byId.values()];
}
