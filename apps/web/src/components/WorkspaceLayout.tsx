import type { WorkerHealth } from '@tracepilot/shared';
import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
import { EvidenceTabs } from './EvidenceTabs';
import { AgentChatPane } from './AgentChatPane';
import { ConfirmModal } from './ConfirmModal';
import { Icon } from './Icon';

export function WorkspaceLayout({
    session: s,
    health,
}: {
    session: DiagnosticSession;
    health?: WorkerHealth | null;
}) {
    return (
        <section className="workspace" data-view={s.view} aria-label="Diagnostic workspace">
            <nav className="segments" aria-label="Workspace view">
                <button aria-pressed={s.view === 'results'} onClick={() => s.setView('results')}>
                    <Icon name="pulse" /> Results
                </button>
                <button aria-pressed={s.view === 'chat'} onClick={() => s.setView('chat')}>
                    <Icon name="spark" /> AI copilot
                </button>
            </nav>
            <EvidenceTabs session={s} />
            <AgentChatPane key={s.state.sessionId} session={s} health={health} />
            {s.state.confirmation && <ConfirmModal session={s} confirmation={s.state.confirmation} />}
        </section>
    );
}
