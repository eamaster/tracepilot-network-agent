import { Header, useHealth } from './Header';
import { Footer } from './Footer';
import { CommandBar } from './CommandBar';
import { WorkspaceLayout } from './WorkspaceLayout';
import { useDiagnosticSession } from '../hooks/useDiagnosticSession';
export function ChatPanel() {
    const session = useDiagnosticSession(),
        health = useHealth(),
        active = session.state.phase !== 'idle' || !!session.state.result;
    return (
        <>
            <Header session={session} active={active} health={health} />
            <main className={active ? 'active' : 'landing'}>
                <CommandBar session={session} />
                {session.state.error && (
                    <p className="alert" role="alert">
                        {session.state.error}
                    </p>
                )}
                {active && <WorkspaceLayout session={session} model={health?.aiModel} />}
            </main>
            <Footer />
        </>
    );
}
