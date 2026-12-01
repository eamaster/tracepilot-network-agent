import { useEffect, useState } from 'react';
import { HealthSchema, type WorkerHealth, DIAGNOSTICS } from '@tracepilot/shared';
import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
import { API_BASE_URL } from '../lib/api';

export function useHealth() {
    const [health, setHealth] = useState<WorkerHealth | null>();
    useEffect(() => {
        const controller = new AbortController();
        async function check() {
            try {
                const res = await fetch(API_BASE_URL + '/api/health', {
                    signal: controller.signal,
                    cache: 'no-store',
                });
                if (!res.ok) throw Error();
                setHealth(HealthSchema.parse(await res.json()));
            } catch {
                if (!controller.signal.aborted) setHealth(null);
            }
        }
        void check();
        const timer = setInterval(check, DIAGNOSTICS.healthRefreshMs);
        return () => {
            clearInterval(timer);
            controller.abort();
        };
    }, []);
    return health;
}
export function Header({
    session,
    active,
    health,
}: {
    session: DiagnosticSession;
    active: boolean;
    health: ReturnType<typeof useHealth>;
}) {
    return (
        <header className="masthead">
            <div className="mast-inner">
                <div className="brand">
                    <span className="brand-mark" aria-hidden="true">
                        ⌁
                    </span>
                    TracePilot
                </div>
                <div className="status-group">
                    <span className={'pill ' + (health ? 'good' : 'warn')}>
                        {health === undefined ? 'Connecting' : health ? 'System Online' : 'Offline'}
                    </span>
                    <span
                        className={'pill ' + (health?.aiAvailable ? 'good' : 'warn')}
                        title={health?.aiModel ?? 'Binding readiness unavailable'}
                    >
                        {health === undefined
                            ? 'AI Checking'
                            : health?.aiAvailable
                              ? 'AI Ready'
                              : 'AI Fallback'}
                    </span>
                    {active && (
                        <button
                            disabled={session.state.phase.startsWith('running')}
                            onClick={session.newRun}
                        >
                            ＋ New Run
                        </button>
                    )}
                </div>
            </div>
        </header>
    );
}
