import { useState } from 'react';
export function CopyButton({ value, label }: { value: string; label: string }) {
    const [status, setStatus] = useState<'copied' | 'manual'>();
    async function copy() {
        try {
            await navigator.clipboard.writeText(value);
            setStatus('copied');
        } catch {
            setStatus('manual');
        }
    }
    return (
        <>
            <button type="button" onClick={copy}>
                {status === 'copied' ? 'Copied' : label}
            </button>
            {status === 'manual' && (
                <label>
                    Copy manually
                    <input readOnly value={value} onFocus={(e) => e.target.select()} />
                </label>
            )}
        </>
    );
}
