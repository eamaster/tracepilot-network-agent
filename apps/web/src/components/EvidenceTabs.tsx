import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
import { Observation } from './capture/Observation';
import { DiagnosticSummaryCard } from './DiagnosticSummaryCard';
import { Icon } from './Icon';

const labels: Record<string, string> = {
    summary: 'Overview',
    check: 'Tool status',
    dns: 'DNS',
    http: 'HTTP',
    identity: 'Network',
    radar: 'Radar',
    packet: 'Capture',
    tls: 'TLS',
    log: 'Run log',
    ripestat: 'RIPEstat',
    routing: 'Routing',
    reputation: 'Reputation',
    threat: 'Threats',
    uptime: 'Uptime',
};

export function EvidenceTabs({ session: s }: { session: DiagnosticSession }) {
    const { runId, target, started, phase, evidence, progress, notes, log } = s.state;
    const running = phase === 'running';
    const group = (type: string) => (type === 'comparison' ? 'packet' : type);
    const groups = new Set(evidence.map((c) => group(c.type)));
    const tabs = Object.keys(labels).filter((key) => key === 'summary' || key === 'log' || groups.has(key));
    const showLog = running || s.tab === 'log';
    return (
        <section className="results panel" aria-label="Diagnostic results">
            <header className="pane-head">
                <div>
                    <h1>{target}</h1>
                    <small>
                        <Icon name="clock" size={14} />
                        <time dateTime={started} title={started}>
                            {started && new Date(started).toLocaleTimeString()}
                        </time>{' '}
                        · {running ? 'Checking…' : phase === 'deep' ? 'In progress' : 'External check'}
                    </small>
                </div>
                <button
                    disabled={!s.online || s.busy || !runId}
                    className="download"
                    title="Download report"
                    aria-label="Download report"
                    onClick={s.download}
                >
                    <Icon name="download" />
                    <span>Report</span>
                </button>
            </header>
            <nav aria-label="Evidence views" className="tabs">
                {tabs.map((tab) => (
                    <button
                        key={tab}
                        disabled={running}
                        aria-pressed={showLog ? tab === 'log' : tab === s.tab}
                        onClick={() => s.setTab(tab)}
                    >
                        {labels[tab]}
                    </button>
                ))}
            </nav>
            <div className="pane-body">
                {showLog ? (
                    <section className="run-log" aria-live="polite">
                        {running && <p className="loading">Collecting external observations…</p>}
                        {log.map((line, i) => (
                            <p key={i}>{line}</p>
                        ))}
                        {progress &&
                            Object.entries(progress).map(([name, status]) => (
                                <p key={name}>
                                    <strong>{name}</strong> · {status.replace(/_/g, ' ')} {notes?.[name]}
                                </p>
                            ))}
                        {!running && !log.length && !progress && <p>No log entries for this run.</p>}
                    </section>
                ) : s.tab === 'summary' ? (
                    <DiagnosticSummaryCard session={s} />
                ) : (
                    evidence
                        .filter((c) => group(c.type) === s.tab)
                        .sort((a, b) => Number(b.type === 'comparison') - Number(a.type === 'comparison'))
                        .map((card) => <Observation card={card} key={card.id} />)
                )}
            </div>
            {!running && (
                <div className="panel-actions">
                    <button disabled={!s.online || s.busy} onClick={s.requestDeep}>
                        <Icon name="tune" />
                        Extended checks
                    </button>
                    {s.tab !== 'summary' && (
                        <button className="quiet" onClick={() => s.setTab('summary')}>
                            Back to overview
                        </button>
                    )}
                </div>
            )}
        </section>
    );
}
