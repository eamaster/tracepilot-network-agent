import { BrandMark } from './BrandMark';
import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
import type { EvidenceCard } from '@tracepilot/shared';
import { Comparison, Observation } from './capture/Observation';
import { DiagnosticSummaryCard } from './DiagnosticSummaryCard';
const names: Record<string, string> = {
    summary: 'Summary',
    dns: 'DNS',
    identity: 'Identity',
    http: 'HTTP',
    radar: 'Radar',
    packet: 'Capture',
    log: 'Log',
    actions: 'Actions',
    tls: 'TLS',
};
export function EvidenceTabs({ session: s }: { session: DiagnosticSession }) {
    const { result, currentTarget, streamingMessages, leftTab, phase } = s.state;
    const cards: EvidenceCard[] = result?.evidence ?? s.state.streamingEvidence;
    const keys = Array.from(
        new Set([
            'summary',
            ...cards.map((c) => c.type).filter((k) => k !== 'comparison'),
            'log',
            'actions',
        ]),
    );
    const tab = leftTab.replace(/^evidence-/, '');
    return (
        <section className="evidence-pane">
            <header className="pane-head">
                <BrandMark />
                <div>
                    <small>Diagnostic run</small>
                    <h2>{currentTarget || result?.target || 'Collecting evidence'}</h2>
                </div>
            </header>
            <nav className="evidence-tabs" aria-label="Evidence views">
                {keys.map((k) => (
                    <button
                        key={k}
                        aria-pressed={k === tab}
                        onClick={() => s.dispatch({ type: 'SET_LEFT_TAB', tab: k })}
                    >
                        {names[k] ?? k} {cards.filter((c) => c.type === k).length || ''}
                    </button>
                ))}
            </nav>
            <div className="pane-scroll">
                {tab === 'summary' &&
                    (result ? (
                        <>
                            <Comparison cards={cards} />
                            <DiagnosticSummaryCard summary={result.summary} />
                        </>
                    ) : (
                        <p>Collecting observations…</p>
                    ))}
                {tab === 'log' && (
                    <>
                        <h2>Diagnostic log</h2>
                        {streamingMessages.length ? (
                            streamingMessages.map((m, i) => (
                                <p className="log-row" key={i}>
                                    {m.content}
                                </p>
                            ))
                        ) : (
                            <p>Waiting for diagnostic events…</p>
                        )}
                    </>
                )}
                {tab === 'actions' && (
                    <div className="actions">
                        <h2>Run actions</h2>
                        <button disabled={!result} onClick={s.handleDownloadReport}>
                            Download report
                        </button>{' '}
                        <button
                            disabled={phase !== 'ready' || s.deepToolsLoading}
                            onClick={s.handleDeepDiagnostics}
                        >
                            Run deep diagnostics
                        </button>
                    </div>
                )}
                {cards
                    .filter((c) => c.type === tab)
                    .map((c) => (
                        <article className="evidence" key={c.id}>
                            <h3>{c.title}</h3>
                            <Observation card={c} />
                            <p>{c.notes}</p>
                            <small>
                                {c.confidence} confidence · {c.sources.map((x) => x.provider).join(', ')}
                            </small>
                            <details>
                                <summary>Evidence details</summary>
                                <pre>{JSON.stringify(c.payload, null, 2)}</pre>
                            </details>
                        </article>
                    ))}
            </div>
        </section>
    );
}
