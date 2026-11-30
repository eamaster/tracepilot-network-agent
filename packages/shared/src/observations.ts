import { DIAGNOSTICS } from './config.js';
import type { EvidenceCard, DNSPayload } from './schemas/evidence.js';

export function httpFinding(payload: EvidenceCard['payload']) {
    return typeof payload.status === 'number' && payload.status >= 100
        ? 'Cloudflare Worker received HTTP ' + payload.status
        : 'Cloudflare Worker: ' + DIAGNOSTICS.noHttp + (payload.error ? ' (' + payload.error + ')' : '');
}
export function dnsFindings(payload: DNSPayload) {
    return (payload.queries ?? []).map(
        (q) =>
            q.resolver +
            ' ' +
            q.recordType +
            ': ' +
            (q.error ??
                (q.rcode ? 'RCODE ' + q.rcode : q.records.map((r) => r.value).join(', ') || 'no answers')),
    );
}
export function observerOf(card: EvidenceCard) {
    return card.observer ?? (['dns', 'http'].includes(card.type) ? 'cloudflare-worker' : 'external-provider');
}
