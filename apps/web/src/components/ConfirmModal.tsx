import { useEffect, useRef, useState } from 'react';
import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
import type { Confirmation } from '../hooks/sessionState';

export function ConfirmModal({
    session: s,
    confirmation,
}: {
    session: DiagnosticSession;
    confirmation: Confirmation;
}) {
    const modal = useRef<HTMLDialogElement>(null);
    const [selected, setSelected] = useState<string[]>([]);
    useEffect(() => {
        const dialog = modal.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    return (
        <dialog ref={modal} aria-labelledby="extended" onCancel={s.cancel}>
            <h2 id="extended">Choose extended checks</h2>
            <p>{confirmation.reason}</p>
            <p>
                Only selected checks will run for <strong>{s.state.target}</strong>. Some can take several
                minutes.
            </p>
            {confirmation.estimatedCost && <p>{confirmation.estimatedCost}</p>}
            {confirmation.tools.map((name) => {
                const tool = s.tools?.find((t) => t.name === name);
                return (
                    <label className="tool" key={name}>
                        <input
                            type="checkbox"
                            checked={selected.includes(name)}
                            onChange={(e) =>
                                setSelected(
                                    e.target.checked
                                        ? [...selected, name]
                                        : selected.filter((t) => t !== name),
                                )
                            }
                        />
                        <span>
                            {tool?.description ?? name}
                            {tool?.estimatedDuration && (
                                <small> · about {Math.ceil(tool.estimatedDuration / 1000)}s</small>
                            )}
                        </span>
                    </label>
                );
            })}
            <div className="dialog-actions">
                <button onClick={s.cancel}>Cancel</button>
                <button
                    className="primary"
                    disabled={!selected.length || !s.online || s.busy}
                    onClick={() => s.confirm(selected)}
                >
                    Run selected ({selected.length})
                </button>
            </div>
        </dialog>
    );
}
