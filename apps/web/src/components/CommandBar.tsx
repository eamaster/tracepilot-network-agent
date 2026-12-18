import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
import { CaptureAttachModal } from './capture/CaptureAttachModal';
import { Icon, type SymbolName } from './Icon';
import { NetworkGlobe } from './NetworkGlobe';

const checks: [SymbolName, string, string][] = [
    ['globe', 'DNS answers', 'Compare IPv4 and IPv6 records from Cloudflare and Google.'],
    ['pulse', 'HTTP response', 'Check the status, first redirect and time to receive headers.'],
    ['network', 'Network owner', 'Find the provider and network behind a public IP address.'],
    ['route', 'Local capture', 'Compare Wireshark frames with the external checks.'],
];

export function CommandBar({ session: s, active }: { session: DiagnosticSession; active: boolean }) {
    const disabled = s.busy || !!s.state.confirmation;
    return (
        <section className="command" aria-label="Run diagnostics">
            {!active && (
                <div className="hero">
                    <div className="lead">
                        <div className="eyebrow">
                            <Icon name="pulse" /> Network diagnostics
                        </div>
                        <h1>
                            Trace a connection<span>.</span>
                        </h1>
                        <p>
                            Check a site from Cloudflare, then compare what happened on your device with a
                            Wireshark capture.
                        </p>
                    </div>
                    <NetworkGlobe />
                </div>
            )}
            <div className="launch-card">
                <div className="launch-row">
                    <form
                        id="run-check"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void s.diagnose();
                        }}
                    >
                        <label className="target-field">
                            <Icon name="globe" size={22} />
                            <input
                                id="target"
                                ref={s.targetRef}
                                aria-label="Diagnostic target"
                                value={s.input}
                                maxLength={500}
                                placeholder="Domain, IPv4 or URL"
                                autoCapitalize="none"
                                autoComplete="off"
                                spellCheck={false}
                                onChange={(e) => s.setInput(e.target.value)}
                                readOnly={disabled}
                            />
                        </label>
                    </form>
                    <CaptureAttachModal
                        value={s.capture}
                        disabled={disabled}
                        onChange={(capture) => {
                            s.setCapture(capture);
                            if (!s.input && capture?.targetFilter) s.setInput(capture.targetFilter);
                        }}
                    />
                    <button
                        type="submit"
                        form="run-check"
                        className="primary diagnose"
                        disabled={disabled || !s.input.trim() || !s.online}
                    >
                        {s.state.phase === 'running' ? 'Checking…' : active ? 'Run again' : 'Diagnose'}{' '}
                        <Icon name={active ? 'refresh' : 'arrow'} />
                    </button>
                </div>
                {!active && (
                    <div className="examples">
                        <span>Try</span>
                        {['example.com', '1.1.1.1', 'https://example.com/docs'].map((value) => (
                            <button
                                key={value}
                                onClick={() => {
                                    s.setInput(value);
                                    s.targetRef.current?.focus();
                                }}
                            >
                                {value}
                            </button>
                        ))}
                    </div>
                )}
            </div>
            {!active && (
                <section className="catalog">
                    <h2>What you can check</h2>
                    <div className="check-grid">
                        {checks.map(([icon, title, description]) => (
                            <article key={title}>
                                <div className="check-icon">
                                    <Icon name={icon} size={22} />
                                </div>
                                <h3>{title}</h3>
                                <p>{description}</p>
                            </article>
                        ))}
                    </div>
                    <details className="tools">
                        <summary>
                            Diagnostic tools {s.tools?.length ? '(' + s.tools.length + ')' : ''}
                        </summary>
                        {!s.online ? (
                            'Reconnect to load available checks.'
                        ) : !s.tools ? (
                            'Loading…'
                        ) : !s.tools.length ? (
                            <button onClick={s.retry}>Retry loading tools</button>
                        ) : (
                            s.tools.map((t) => (
                                <p key={t.name}>
                                    {t.description}{' '}
                                    <small>
                                        · {t.category === 'deep' ? 'Requires confirmation' : 'Standard check'}
                                    </small>
                                </p>
                            ))
                        )}
                    </details>
                </section>
            )}
        </section>
    );
}
