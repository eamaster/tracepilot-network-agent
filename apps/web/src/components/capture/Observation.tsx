import {
    CAPTURE_UI as U,
    observerOf,
    httpFinding,
    dnsStats,
    type EvidenceCard,
    type DNSPayload,
} from '@tracepilot/shared';
import { CopyButton } from './CopyButton';

function DnsDetails({ dns }: { dns: DNSPayload }) {
    const stats = dnsStats(dns);
    return (
        <>
            <p>
                {stats.label}. {stats.different && U.resolverNote}
            </p>
            {dns.queries?.map((q) => (
                <section className="query" key={q.resolver + q.recordType}>
                    <h3>
                        {q.resolver} · {q.recordType}{' '}
                        <small>
                            {q.latencyMs} ms · {q.error || 'RCODE ' + (q.rcode ?? 'unavailable')}
                        </small>
                    </h3>
                    {q.records.map((r, i) => (
                        <div key={i}>
                            <code>{r.value}</code>
                            <small>
                                {r.type}
                                {r.ttl != null && ' · TTL ' + r.ttl + 's'}
                            </small>
                        </div>
                    ))}
                    {!q.records.length && (
                        <p>
                            {q.rcode === 3
                                ? 'Name not found (NXDOMAIN)'
                                : q.rcode === 0
                                  ? 'No records for this query'
                                  : 'No answer available'}
                        </p>
                    )}
                </section>
            ))}
        </>
    );
}
function Facts({ fields }: { fields: Record<string, unknown> }) {
    return (
        <dl>
            {Object.entries(fields)
                .filter(([, value]) => value != null && value !== '')
                .map(([key, value]) => (
                    <div key={key}>
                        <dt>{key}</dt>
                        <dd>{String(value)}</dd>
                    </div>
                ))}
        </dl>
    );
}
export function Observation({ card }: { card: EvidenceCard }) {
    const p = card.payload;
    return (
        <article className="observation">
            <small>
                {U.observers[observerOf(card)]} {card.observerLabel} ·{' '}
                {new Date(card.timestamp).toLocaleString()}
            </small>
            <h2>{card.title}</h2>
            {card.type === 'dns' && <DnsDetails dns={p as DNSPayload} />}
            {card.type === 'http' && !p.tcpProbe && (
                <>
                    <p>{httpFinding(p)}</p>
                    <Facts
                        fields={{
                            URL: p.url,
                            Status: p.statusText,
                            Duration: p.timing && p.timing.total + ' ms',
                            ...p.headers,
                        }}
                    />
                </>
            )}
            {p.tcpProbe?.ports?.map(
                (port: { port: number; success: boolean; latency: number; error?: string }) => (
                    <p key={port.port}>
                        TCP {port.port} · {port.success ? 'Connected' : (port.error ?? 'No connection')} ·{' '}
                        {port.latency} ms
                    </p>
                ),
            )}
            {card.type === 'identity' && (
                <>
                    <Facts
                        fields={{
                            Address: p.ip,
                            Network: p.asn?.name || p.asn?.org,
                            ASN: p.asn?.number,
                            Prefix: p.prefix,
                            'Approximate location': [p.geo?.city, p.geo?.region, p.geo?.country]
                                .filter(Boolean)
                                .join(', '),
                        }}
                    />
                    {p.ip && (
                        <p>Ownership applies to this address. A hostname can point to several networks.</p>
                    )}
                </>
            )}
            {p.rdap && (
                <Facts
                    fields={{
                        Registrar: p.rdap.registrar,
                        Status: p.rdap.status?.join(', '),
                        Registered: p.rdap.registered,
                        Expiry: p.rdap.expires,
                    }}
                />
            )}
            {p.peeringdb && (
                <Facts
                    fields={{
                        Name: p.peeringdb.name,
                        Website: p.peeringdb.website,
                        Policy: p.peeringdb.policyGeneral,
                    }}
                />
            )}
            {card.type === 'routing' && (
                <Facts fields={{ Probes: p.probeCount, Region: p.region, Measurement: p.measurementId }} />
            )}
            {card.type === 'ripestat' && (
                <Facts fields={{ ASN: p.asn, Holder: p.asnHolder, Prefix: p.prefix, Registry: p.rir }} />
            )}
            {card.type === 'tls' && (
                <Facts
                    fields={{
                        Grade: p.grade,
                        Expires: p.certExpiry,
                        Protocols: p.protocols?.join(', '),
                        Certificates: p.ctSearch?.totalCertificates,
                    }}
                />
            )}
            {card.type === 'radar' && (
                <>
                    <Facts
                        fields={{
                            'Global rank': p.ranking?.global ?? 'Unavailable',
                            Categories: p.categories?.join(', '),
                        }}
                    />
                    <p>Popularity data cannot establish whether a site is reachable.</p>
                </>
            )}
            {card.type === 'comparison' && <p>{p.conclusion}</p>}
            {p.timeWindow && (
                <small>
                    Capture window · {p.timeWindow.startIso} – {p.timeWindow.endIso}
                </small>
            )}
            {!!p.frameNumbers?.length && (
                <div className="frames">
                    <span>Frames {p.frameNumbers.join(', ')}</span>
                    <CopyButton label={U.copy} value={'frame.number in {' + p.frameNumbers.join(' ') + '}'} />
                </div>
            )}
            {card.notes && card.type !== 'http' && card.type !== 'dns' && (
                <p>
                    {card.type === 'comparison' && <strong>AI explanation · </strong>}
                    {card.notes}
                </p>
            )}
            <small>
                {card.confidence === 'med' ? 'Medium' : card.confidence} confidence ·{' '}
                {card.sources.map((x) => x.provider).join(', ')}
            </small>
            <details>
                <summary>Raw evidence</summary>
                <pre>{JSON.stringify(p, null, 2)}</pre>
            </details>
        </article>
    );
}
