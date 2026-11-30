import { DIAGNOSTICS as C, LocalCaptureSummarySchema, type PacketFinding } from '@tracepilot/shared';

type Field = (typeof C.fields)[number];
function row(line: string) {
    const cells = line.split('\t');
    return Object.fromEntries(C.fields.map((key, i) => [key, cells[i] ?? ''])) as Record<Field, string>;
}
type Row = ReturnType<typeof row>;
const src = (r: Row) => r['ip.src'] || r['ipv6.src'];
const dst = (r: Row) => r['ip.dst'] || r['ipv6.dst'];
const iso = (r: Row) => new Date(Number(r['frame.time_epoch']) * 1000).toISOString();
const frame = (r: Row) => Number(r['frame.number']);
const canonical = (v: string) => v.toLowerCase().replace(/\.$/, '');
const enabled = (field: string) => field === '1' || field.toLowerCase() === 'true';
const values = (s: string) => s.split(',').filter(Boolean);

export function correlate(output: string, targetFilter: string | null, observationPoint: string) {
    const rows = output.trimEnd().split('\n').filter(Boolean).map(row);
    if (!rows.length) throw new Error('Capture contains no frames');
    const findings: PacketFinding[] = [];
    const addresses = new Set([canonical(targetFilter ?? '')]);
    const matches = (name: string) => !targetFilter || canonical(name) === canonical(targetFilter);
    const dns = new Map<string, Row[]>();
    const streams = new Map<string, Row[]>();
    for (const r of rows) {
        if (r['dns.qry.name'] && matches(r['dns.qry.name'])) {
            // TShark links a response to its query even when DNS IDs repeat.
            const id = r['dns.response_to'] || r['frame.number'];
            const group = dns.get(id) ?? [];
            group.push(r);
            dns.set(id, group);
            for (const ip of [...values(r['dns.a']), ...values(r['dns.aaaa'])]) addresses.add(ip);
        }
        if (r['tcp.stream']) {
            const id = r['tcp.stream'];
            const group = streams.get(id) ?? [];
            group.push(r);
            streams.set(id, group);
        }
    }
    function base(group: Row[]) {
        return { frameNumbers: group.map(frame), timestampIso: iso(group[0]), observationPoint };
    }
    for (const group of dns.values()) {
        const r = group[0],
            reply = group.find((v) => enabled(v['dns.flags.response']));
        const code = reply ? Number(reply['dns.flags.rcode']) : null;
        const status = !reply ? 'no_reply' : code === 3 ? 'nxdomain' : code === 2 ? 'servfail' : 'answered';
        findings.push({
            ...base(group),
            category: 'dns',
            queryName: r['dns.qry.name'],
            queryType:
                ({ '1': 'A', '28': 'AAAA' } as Record<string, string>)[r['dns.qry.type']] ??
                r['dns.qry.type'],
            resolvedAddresses: reply ? [...values(reply['dns.a']), ...values(reply['dns.aaaa'])] : [],
            rcode: code,
            status,
            summaryText: reply ? 'DNS reply, RCODE ' + code : 'DNS: ' + C.noReply,
        });
    }
    for (const group of streams.values()) {
        const syns = group.filter((r) => enabled(r['tcp.flags.syn']) && !enabled(r['tcp.flags.ack']));
        const hello = group.find((r) => r['tls.handshake.extensions_server_name']);
        const initiating = syns[0] ?? hello;
        const first = initiating ?? group[0];
        const peer = dst(first),
            port = Number(first['tcp.dstport']);
        if (
            targetFilter &&
            !addresses.has(peer) &&
            !(hello && matches(hello['tls.handshake.extensions_server_name']))
        )
            continue;
        const synAck = group.find(
            (r) => enabled(r['tcp.flags.syn']) && enabled(r['tcp.flags.ack']) && src(r) === peer,
        );
        const ack =
            synAck &&
            group.find(
                (r) =>
                    frame(r) > frame(synAck) &&
                    src(r) === src(first) &&
                    enabled(r['tcp.flags.ack']) &&
                    !enabled(r['tcp.flags.reset']) &&
                    !enabled(r['tcp.flags.syn']),
            );
        const reset = group.find((r) => enabled(r['tcp.flags.reset']));
        if (syns.length || reset) {
            const relevant = new Set([...syns, synAck, ack, reset].filter(Boolean));
            const status = reset
                ? 'reset'
                : synAck && ack
                  ? 'established'
                  : syns.length && !group.some((r) => src(r) === peer)
                    ? 'no_reply'
                    : 'incomplete';
            findings.push({
                ...base(group.filter((r) => relevant.has(r))),
                category: 'tcp',
                dstIp: peer,
                dstPort: port,
                synCount: syns.length,
                synAckObserved: !!synAck,
                rstObserved: !!reset,
                rstBy: reset ? (initiating ? (src(reset) === peer ? 'remote' : 'local') : 'unknown') : null,
                retransmissionCount: group.filter((r) => r['tcp.analysis.retransmission']).length,
                status,
                summaryText: status === 'no_reply' ? 'TCP: ' + C.noReply : 'TCP ' + status,
            });
        }
        for (const r of group.filter((r) => r['tls.alert_message.desc'])) {
            const level = r['tls.alert_message.level'];
            findings.push({
                ...base([r]),
                category: 'tls',
                dstIp: peer,
                dstPort: port,
                sni: hello?.['tls.handshake.extensions_server_name'] ?? null,
                alertLevel: level === '2' ? 'fatal' : level === '1' ? 'warning' : 'unknown',
                alertDescription: 'TLS alert ' + r['tls.alert_message.desc'],
                alertCode: Number(r['tls.alert_message.desc']),
                summaryText: 'Visible TLS alert ' + r['tls.alert_message.desc'],
            });
        }
    }
    const times = rows.map((r) => Date.parse(iso(r)));
    const start = times.reduce((a, b) => Math.min(a, b)),
        end = times.reduce((a, b) => Math.max(a, b));
    return LocalCaptureSummarySchema.parse({
        schemaVersion: 1,
        captureTool: 'tshark',
        observationPoint,
        targetFilter,
        totalFramesInspected: rows.length,
        timeWindow: {
            startIso: new Date(start).toISOString(),
            endIso: new Date(end).toISOString(),
            durationMs: end - start,
        },
        findings: findings.sort((a, b) => a.frameNumbers[0] - b.frameNumbers[0]),
    });
}
