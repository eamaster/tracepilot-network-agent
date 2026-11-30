import {
    CAPTURE_UI as U,
    observerOf,
    httpFinding,
    type EvidenceCard,
    type DNSPayload,
} from '@tracepilot/shared';
export function Comparison({ cards }: { cards: EvidenceCard[] }) {
    const p = cards.find((c) => c.type === 'comparison')?.payload;
    return p ? (
        <section className="observation">
            <h3>{U.comparison}</h3>
            <strong>{U.external}</strong>
            <p>{p.external}</p>
            <strong>{U.local}</strong>
            <p>{p.local}</p>
            <p>{p.conclusion}</p>
            {p.timeWindow && (
                <small>
                    Capture window: {p.timeWindow.startIso} – {p.timeWindow.endIso}
                </small>
            )}
        </section>
    ) : null;
}
export function Observation({ card }: { card: EvidenceCard }) {
    const p = card.payload,
        queries = (p as DNSPayload).queries;
    return (
        <div className="observation">
            <small>
                {U.observers[observerOf(card)]} {card.observerLabel}
            </small>
            {card.type === 'http' && !p.tcpProbe && (
                <p>
                    {httpFinding(p)} {p.errorCode}
                </p>
            )}
            {queries && (
                <>
                    <table>
                        <thead>
                            <tr>
                                <th>Resolver</th>
                                <th>Type</th>
                                <th>Answer</th>
                            </tr>
                        </thead>
                        <tbody>
                            {queries.map((q) => (
                                <tr key={q.resolver + q.recordType}>
                                    <td>{q.resolver}</td>
                                    <td>{q.recordType}</td>
                                    <td>
                                        {q.error ??
                                            (q.rcode
                                                ? 'RCODE ' + q.rcode
                                                : q.records.map((r) => r.value).join(', ') || 'No answers')}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {p.resolverComparison?.mismatch && (
                        <p>
                            {U.resolverNote} {p.resolverComparison.differences?.join(', ')}
                        </p>
                    )}
                </>
            )}
            {p.frameNumbers?.length > 0 && (
                <div>
                    {p.frameNumbers.map((n: number) => (
                        <span className="frame" key={n}>
                            #{n}
                        </span>
                    ))}{' '}
                    <button
                        onClick={() =>
                            navigator.clipboard.writeText(
                                'frame.number in {' + p.frameNumbers.join(' ') + '}',
                            )
                        }
                    >
                        {U.copy}
                    </button>
                </div>
            )}
        </div>
    );
}
