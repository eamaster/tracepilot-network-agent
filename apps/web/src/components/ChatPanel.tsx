import { Header, useHealth } from './Header';
import { Footer } from './Footer';
import { CommandBar } from './CommandBar';
import { WorkspaceLayout } from './WorkspaceLayout';
import { useDiagnosticSession } from '../hooks/useDiagnosticSession';

export function ChatPanel() {
    const session = useDiagnosticSession();
    const health = useHealth(session.online);
    const active = session.state.phase !== 'idle';
    return (
        <>
            <a
                className="skip"
                href="#target"
                onClick={(e) => {
                    e.preventDefault();
                    session.targetRef.current?.focus();
                }}
            >
                Skip to diagnostic target
            </a>
            <Header session={session} active={active} health={health} />
            <main className={'shell ' + (active ? 'active' : 'landing')}>
                {!session.online && (
                    <p className="notice" role="status">
                        You’re offline. You can preview a capture file here. Reconnect to run checks, ask AI
                        or download a report.
                    </p>
                )}
                {session.resume && session.online && !session.state.error && (
                    <p role="status">Restoring your last run…</p>
                )}
                <CommandBar session={session} active={active} />
                {session.state.error && (
                    <div className="alert" role="alert">
                        {session.state.error}
                        {session.resume && <button onClick={session.retry}>Retry</button>}
                    </div>
                )}
                {active && <WorkspaceLayout session={session} health={health} />}
            </main>
            <Footer />
        </>
    );
}
