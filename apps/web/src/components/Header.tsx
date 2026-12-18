import { useEffect, useState } from 'react';
import { DIAGNOSTICS, HealthSchema, type WorkerHealth } from '@tracepilot/shared';
import { BrandMark } from './BrandMark';
import { Icon } from './Icon';
import { Install } from './Install';
import { request } from '../lib/api';
import type { DiagnosticSession } from '../hooks/useDiagnosticSession';

export function useHealth(online: boolean) {
    const [health, setHealth] = useState<WorkerHealth | null>();
    useEffect(() => {
        if (!online) {
            setHealth(undefined);
            return;
        }
        const task = new AbortController();
        let timer: number;
        async function check() {
            const controller = new AbortController();
            const timeout = window.setTimeout(() => controller.abort(), DIAGNOSTICS.healthTimeoutMs);
            const abort = () => controller.abort();
            task.signal.addEventListener('abort', abort);
            try {
                const data = await (await request('health', { signal: controller.signal })).json();
                if (!task.signal.aborted) setHealth(HealthSchema.parse(data));
            } catch {
                if (!task.signal.aborted) setHealth(null);
            } finally {
                clearTimeout(timeout);
                task.signal.removeEventListener('abort', abort);
                if (!task.signal.aborted) timer = window.setTimeout(check, DIAGNOSTICS.healthRefreshMs);
            }
        }
        void check();
        return () => {
            clearTimeout(timer);
            task.abort();
        };
    }, [online]);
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
    const { online } = session;
    const status = !online
        ? 'Offline'
        : health === undefined
          ? 'Connecting'
          : health
            ? 'API online'
            : 'API unavailable';
    return (
        <header className="masthead">
            <div className="shell mast-inner">
                <div className="brand">
                    <BrandMark />
                    TracePilot
                </div>
                <div role="status" className={'connection ' + (health && online ? 'good' : 'warn')}>
                    {status}
                </div>
                <Install />
                {active && (
                    <button onClick={session.newRun} disabled={session.busy}>
                        <Icon name="plus" />
                        <span>New run</span>
                    </button>
                )}
            </div>
        </header>
    );
}
