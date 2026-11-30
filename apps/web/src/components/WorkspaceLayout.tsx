import { useState } from 'react';
import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
import { EvidenceTabs } from './EvidenceTabs';
import { AgentChatPane } from './AgentChatPane';
export function WorkspaceLayout({ session, model }: { session: DiagnosticSession; model?: string | null }) {
    const [view, setView] = useState('diagnostics'),
        [read, setRead] = useState(0);
    const replies = session.state.conversationHistory.filter(
        (m) => m.kind === 'confirmation' || m.role === 'assistant',
    ).length;
    function switchView(v: string) {
        setView(v);
        setRead(replies);
    }
    return (
        <section className="workspace" data-view={view}>
            <nav className="segments" aria-label="Workspace view">
                <button aria-pressed={view === 'diagnostics'} onClick={() => switchView('diagnostics')}>
                    Diagnostics
                </button>
                <button aria-pressed={view === 'chat'} onClick={() => switchView('chat')}>
                    AI Chat {view !== 'chat' && replies > read ? '(' + String(replies - read) + ')' : ''}
                </button>
            </nav>
            <EvidenceTabs session={session} />
            <AgentChatPane session={session} model={model} />
        </section>
    );
}
