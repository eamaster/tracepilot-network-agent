import { httpFinding } from './observations.js';
import type { DNSPayload, EvidenceCard, HTTPPayload, IdentityPayload } from './schemas/evidence.js';

export type Tone = 'good' | 'warn' | 'bad' | 'neutral';

export function dnsStats(dns: DNSPayload) {
    const queries = dns.queries ?? [];
    const count = (type: string) =>
        new Set(dns.records.filter((r) => r.type === type).map((r) => r.value)).size;
    const v4 = count('A'),
        v6 = count('AAAA');
    const missing = !v4 && !v6;
    const incomplete = queries.some((q) => q.error || q.rcode !== 0);
    const different = !!dns.resolverComparison?.mismatch;
    const compared =
        queries.length > 0 &&
        queries.every((q) =>
            queries.some((other) => q.recordType === other.recordType && q.resolver !== other.resolver),
        );
    const label = missing
        ? queries.length && queries.every((q) => q.rcode === 3)
            ? 'Name not found'
            : 'No addresses returned'
        : incomplete
          ? 'Partial DNS results'
          : different
            ? 'Resolver answers differ'
            : compared
              ? 'Resolvers agree'
              : 'Addresses returned';
    return { v4, v6, missing, incomplete, different, label };
}

export function isRedirect(status: number | null, location?: string) {
    return !!location && status != null && [301, 302, 303, 307, 308].includes(status);
}

function responseGuidance(http?: HTTPPayload): {
    headline: string;
    tone: Tone;
    advice: string;
    question: string;
} {
    const status = http?.status;
    if (!http)
        return {
            headline: 'HTTP check unavailable',
            tone: 'neutral',
            advice: 'Check the run log and retry before drawing a conclusion about reachability.',
            question: 'Which checks are missing?',
        };
    if (!status)
        return {
            headline:
                http.errorCode === 'DNS' ? 'HTTP stopped at DNS validation' : 'No HTTP response received',
            tone: 'bad',
            advice:
                http.errorCode === 'DNS'
                    ? 'Check the DNS answers for a public address. The Worker could not start the HTTP request.'
                    : 'Try the same URL from the affected device. Compare the connection and TLS handshake with a short capture.',
            question: 'What prevented a response?',
        };
    if (isRedirect(status, http.headers?.location ?? http.redirectChain?.[0]))
        return {
            headline:
                http.blockReason === 'bot_protection' ? 'Possible browser challenge' : 'Redirect received',
            tone: http.potentialBlock ? 'warn' : 'neutral',
            advice: 'Review the destination in HTTP details. The Worker stopped at the first redirect. Test the destination separately if you trust it.',
            question: 'Where does the redirect lead?',
        };
    if (status === 403 || status === 401)
        return {
            headline: status === 403 ? 'Worker request refused' : 'Authentication required',
            tone: 'warn',
            advice: 'Compare the same URL in a signed-in browser. The Worker sends no login cookies. Check access rules if you manage the site.',
            question: 'Why might the browser get a different result?',
        };
    if (status === 429)
        return {
            headline: 'Worker request rate limited',
            tone: 'warn',
            advice: 'Pause retries. Respect the Retry-After header when present, then compare with a browser request.',
            question: 'When should I retry?',
        };
    if (status >= 500)
        return {
            headline: 'Server error returned',
            tone: 'bad',
            advice: 'Check the same URL from another network. If you manage this site, compare the run time with origin and proxy logs.',
            question: 'What could cause this server error?',
        };
    if (status >= 400)
        return {
            headline: status === 404 ? 'Page not found' : 'Request rejected',
            tone: 'warn',
            advice: 'Check the URL path and spelling. The server responded, so this result alone does not indicate a network outage.',
            question: 'What does HTTP ' + status + ' mean?',
        };
    if (status < 200 || status >= 300)
        return {
            headline: 'HTTP response received',
            tone: 'neutral',
            advice: 'Inspect the status and headers before assuming that the page loaded.',
            question: 'How should I interpret this status?',
        };
    return {
        headline: 'Reachable from Cloudflare',
        tone: 'good',
        advice: 'If the page still fails on your device, attach a capture summary to compare DNS, TCP and TLS on your network.',
        question: 'Why might it fail on my device?',
    };
}

// One interpretation for streamed runs, saved reports, deep checks and the browser.
export function diagnoseEvidence(cards: EvidenceCard[]) {
    const dns = cards.find((c) => c.type === 'dns')?.payload as DNSPayload | undefined;
    const http = cards.find((c) => c.type === 'http' && !c.payload.tcpProbe)?.payload as
        | HTTPPayload
        | undefined;
    const identity = cards.find((c) => c.type === 'identity' && c.payload.ip)?.payload as
        | IdentityPayload
        | undefined;
    const comparison = cards.find((c) => c.type === 'comparison')?.payload;
    const stats = dns && dnsStats(dns);
    const guidance = responseGuidance(http);
    let { headline, tone } = guidance;
    const findings: string[] = [],
        steps: string[] = [],
        questions: string[] = [];
    if (comparison?.conclusion) {
        findings.push(comparison.conclusion);
        questions.push('Explain the capture comparison');
        if (comparison.frameNumbers?.length) {
            headline = 'Local path needs review';
            tone = 'warn';
            steps.push(
                'Inspect the cited frames in Wireshark and confirm that the capture covers the right interface and time window.',
            );
        }
    } else if (http) findings.push(httpFinding(http));
    if (stats) {
        const { label, missing, different, incomplete, v4, v6 } = stats;
        findings.push(missing ? label : label + ' · ' + v4 + ' IPv4 and ' + v6 + ' IPv6 addresses');
        if (missing || different || incomplete) {
            if (tone === 'good') tone = 'warn';
            if (missing && (!http || http.errorCode === 'DNS')) headline = label;
            steps.push(
                missing
                    ? 'Verify the hostname and its A and AAAA records with the DNS provider.'
                    : incomplete
                      ? 'Review the failed resolver queries and repeat them before comparing addresses.'
                      : 'Compare the answers with your device. A CDN can return different addresses by location.',
            );
        }
        questions.push(different ? 'Why do DNS answers differ?' : 'Explain the DNS results');
    }
    if (!comparison || guidance.tone !== 'good') steps.push(guidance.advice);
    if (comparison && !steps.length)
        steps.push('Review the capture window and target before ruling out a local issue.');
    questions.unshift(guidance.question);
    if (identity?.asn?.number) findings.push('Network for ' + identity.ip + ' · AS' + identity.asn.number);
    for (const card of cards) {
        const p = card.payload;
        if ((card.type === 'http' && !p.tcpProbe) || ['dns', 'packet', 'comparison'].includes(card.type))
            continue;
        if (p.error) findings.push(card.title + ' · ' + p.error);
        if (p.tcpProbe?.ports)
            for (const port of p.tcpProbe.ports)
                findings.push(
                    'TCP ' +
                        port.port +
                        (port.success ? ' connected from Cloudflare' : ' did not connect from Cloudflare'),
                );
        if (p.grade) findings.push('TLS grade ' + p.grade);
        if (p.issues?.length) {
            findings.push(card.title + ' · ' + p.issues.join(', '));
            if (card.type === 'tls')
                steps.push('Check the certificate chain and expiry for the affected hostname.');
        }
        if (
            p.malicious ||
            p.match ||
            p.matches?.length ||
            (card.type === 'threat' && p.queryStatus === 'ok')
        ) {
            tone = 'warn';
            headline = 'Provider match needs review';
            findings.push(card.title + ' reported a match');
            steps.push('Review the provider’s evidence before visiting the flagged destination.');
        }
    }
    if (stats?.v6) questions.push('Was IPv6 connectivity tested?');
    if (identity?.asn?.number) questions.push('Who operates this network?');
    const summary = {
        whatChecked: [...new Set(cards.map((c) => c.title))],
        whatFound: [...new Set(findings.length ? findings : [headline])],
        nextSteps: [...new Set(steps)],
    };
    return { headline, tone, http, stats, identity, comparison, questions: questions.slice(0, 3), summary };
}

export function deriveSummaryFromEvidence(cards: EvidenceCard[]) {
    return diagnoseEvidence(cards).summary;
}
