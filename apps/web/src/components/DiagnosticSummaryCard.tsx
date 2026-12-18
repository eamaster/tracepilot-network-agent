import { httpFinding } from '@tracepilot/shared';
import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
import { Icon, type SymbolName } from './Icon';

export function DiagnosticSummaryCard({ session: s }: { session: DiagnosticSession }) {
    const { headline, tone, http, identity, stats, summary, comparison } = s.diagnosis;
    const timing = http?.timing?.total;
    const metrics: { tab: string; icon: SymbolName; name: string; value: string; description: string }[] = [];
    if (stats)
        metrics.push({
            tab: 'dns',
            icon: 'globe',
            name: 'DNS',
            value: stats.label,
            description: stats.v4 + ' IPv4 · ' + stats.v6 + ' IPv6',
        });
    if (http)
        metrics.push({
            tab: 'http',
            icon: 'pulse',
            name: 'HTTP',
            value: http.status ? String(http.status) + ' ' + (http.statusText ?? '') : 'No response',
            description:
                timing != null
                    ? timing + ' ms ' + (http.status ? 'to headers' : 'elapsed')
                    : (http.errorCode ?? 'Timing unavailable'),
        });
    if (identity)
        metrics.push({
            tab: 'identity',
            icon: 'network',
            name: 'Network',
            value: identity.asn?.name || identity.asn?.org || identity.ip,
            description: identity.asn?.number ? 'AS' + identity.asn.number : 'Owner unavailable',
        });
    return (
        <article className="overview">
            <div className={'verdict ' + tone} role="status">
                <Icon name={tone === 'good' ? 'check' : tone === 'neutral' ? 'route' : 'alert'} size={26} />
                <div>
                    <h2>{headline}</h2>
                    <p>
                        {comparison
                            ? comparison.local
                            : http?.error ||
                              (http?.status
                                  ? httpFinding(http) + '. Your device may see a different result.'
                                  : 'No HTTP result was recorded for this run.')}
                    </p>
                </div>
            </div>
            <div className="metrics">
                {metrics.map((m) => (
                    <button key={m.tab} onClick={() => s.setTab(m.tab)}>
                        <span>
                            <Icon name={m.icon} size={17} />
                            {m.name}
                            <Icon name="chevron" size={16} />
                        </span>
                        <strong>{m.value}</strong>
                        <small>{m.description}</small>
                    </button>
                ))}
            </div>
            {comparison && (
                <button className="capture-link" onClick={() => s.setTab('packet')}>
                    <Icon name="route" />
                    Compare capture and external checks <Icon name="arrow" />
                </button>
            )}
            <div className="advice">
                <h3>What to try next</h3>
                {summary.nextSteps.map((text) => (
                    <p key={text}>{text}</p>
                ))}
            </div>
        </article>
    );
}
