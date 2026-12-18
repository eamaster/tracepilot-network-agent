import { targetURL } from '@tracepilot/shared';
import {
    type EvidenceCard,
    type LocalCaptureSummary,
    type PacketFinding,
    httpFinding,
} from '@tracepilot/shared';

export function compareCapture(target: string, evidence: EvidenceCard[], capture: LocalCaptureSummary) {
    const url = targetURL(target);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const port = Number(url.port || (url.protocol === 'http:' ? 80 : 443));
    const dns = capture.findings.filter(
        (f): f is Extract<PacketFinding, { category: 'dns' }> =>
            f.category === 'dns' && f.queryName.toLowerCase().replace(/\.$/, '') === host,
    );
    const ips = new Set([host, ...dns.flatMap((f) => f.resolvedAddresses)]);
    const remoteDns = evidence.find((e) => e.type === 'dns')?.payload;
    const http = evidence.find((e) => e.type === 'http' && !e.payload.tcpProbe);
    const external = http ? httpFinding(http.payload) : 'No external HTTP observation available';
    const scoped = capture.findings.filter(
        (f) =>
            f.category !== 'dns' &&
            f.dstPort === port &&
            (ips.has(f.dstIp) || (f.category === 'tls' && f.sni === host)),
    );
    const failures = dns.filter(
        (f) =>
            f.status !== 'answered' &&
            remoteDns?.queries?.some(
                (q: any) =>
                    q.recordType === f.queryType && q.records.some((r: any) => r.type === f.queryType),
            ),
    );
    const difference = dns.find(
        (f) =>
            f.status === 'answered' &&
            f.resolvedAddresses.length &&
            remoteDns?.queries?.some(
                (q: any) =>
                    q.recordType === f.queryType &&
                    q.rcode === 0 &&
                    q.records.some((r: any) => r.type === f.queryType),
            ) &&
            !f.resolvedAddresses.some((ip) => remoteDns?.records?.some((r: any) => r.value === ip)),
    );
    const trouble =
        failures.at(0) ??
        difference ??
        scoped.find((f) => f.category === 'tcp' && ['no_reply', 'reset'].includes(f.status)) ??
        scoped.find((f) => f.category === 'tls' && f.alertLevel === 'fatal');
    const local = trouble
        ? (trouble === difference
              ? 'Local and external DNS answers differ. CDN steering can explain this.'
              : trouble.summaryText) +
          ' (frames ' +
          trouble.frameNumbers.join(', ') +
          ')'
        : 'No matching DNS, TCP or TLS failure established';
    const layer = trouble?.category.toUpperCase();
    const positive =
        Number(http?.payload.status) >= 100 ||
        (trouble?.category === 'tcp' &&
            evidence.some((e) => e.payload.tcpProbe?.ports?.some((p: any) => p.port === port && p.success)));
    const conclusion =
        trouble && (positive || trouble.category === 'dns')
            ? external +
              '. First observed difference at ' +
              layer +
              ': ' +
              local +
              '. The capture alone cannot locate the cause along the path.'
            : external + '. ' + local + '. Evidence is insufficient to establish a point of divergence.';
    return { external, local, conclusion, frameNumbers: trouble?.frameNumbers ?? [] };
}
