import { useState } from 'react';
import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
import { CaptureAttachModal } from './capture/CaptureAttachModal';
const checks = [
    ['DNS', 'Resolver comparison', 'Compare IPv4 and IPv6 answers from public resolvers.'],
    ['HTTP', 'Endpoint reachability', 'Inspect response status, redirects and timing.'],
    ['ASN', 'Network identity', 'Identify the network and provider behind a target.'],
    ['PCAP', 'Local capture', 'Compare packet-level evidence with the external view.'],
];
export function CommandBar({ session: s }: { session: DiagnosticSession }) {
    const active = s.state.phase !== 'idle' || !!s.state.result;
    const [target, setTarget] = useState('');
    const disabled = s.state.phase.startsWith('running') || s.state.phase === 'awaiting_confirmation';
    const value = active ? target : s.state.composerText;
    return (
        <section className="command">
            {!active && (
                <header className="hero">
                    <div className="signal" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                        <b>⌁</b>
                    </div>
                    <h1>Network diagnostics</h1>
                    <p>
                        Trace a connection from DNS to HTTP. Compare what the edge sees with your own
                        capture.
                    </p>
                </header>
            )}
            <div className="launch-card">
                <label htmlFor="target">Diagnostic target</label>
                <div className="launch-row">
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            void s.diagnose(value);
                        }}
                    >
                        <input
                            id="target"
                            ref={active ? undefined : s.inputRef}
                            placeholder="Enter domain, IP, or URL…"
                            value={value}
                            onChange={(e) =>
                                active
                                    ? setTarget(e.target.value)
                                    : s.dispatch({ type: 'SET_COMPOSER_TEXT', text: e.target.value })
                            }
                        />
                        <button className="primary" disabled={disabled || !value.trim()}>
                            Diagnose →
                        </button>
                    </form>
                    <CaptureAttachModal value={s.capture} onChange={s.setCapture} />
                </div>
                {!active && (
                    <div className="examples">
                        <small>Try</small>
                        {['google.com', '1.1.1.1', 'https://example.com', 'google.com slow in Asia'].map(
                            (t) => (
                                <button className="chip" key={t} onClick={() => s.handleExampleClick(t)}>
                                    {t}
                                </button>
                            ),
                        )}
                    </div>
                )}
            </div>
            {!active && (
                <details className="catalog" open>
                    <summary>What TracePilot checks</summary>
                    <div className="check-grid">
                        {checks.map(([symbol, title, description]) => (
                            <article key={symbol}>
                                <span className="protocol">{symbol}</span>
                                <h3>{title}</h3>
                                <p>{description}</p>
                            </article>
                        ))}
                    </div>
                    <details className="tool-list">
                        <summary>Available diagnostic tools</summary>
                        {s.toolsLoading
                            ? 'Loading…'
                            : (s.toolsError ??
                              s.tools.map((t) => (
                                  <p key={t.name}>
                                      <b>{t.name}</b> · {t.description}
                                  </p>
                              )))}
                    </details>
                </details>
            )}
        </section>
    );
}
