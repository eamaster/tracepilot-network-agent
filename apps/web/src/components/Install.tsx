import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

interface InstallPrompt extends Event {
    prompt(): Promise<unknown>;
}

export function Install() {
    const [prompt, setPrompt] = useState<InstallPrompt>();
    const [installed, setInstalled] = useState(() => window.matchMedia('(display-mode: standalone)').matches);
    const help = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        function available(event: Event) {
            event.preventDefault();
            setPrompt(event as InstallPrompt);
        }
        function complete() {
            setInstalled(true);
        }
        window.addEventListener('beforeinstallprompt', available);
        window.addEventListener('appinstalled', complete);
        return () => {
            window.removeEventListener('beforeinstallprompt', available);
            window.removeEventListener('appinstalled', complete);
        };
    }, []);
    if (installed || !import.meta.env.PROD || !('serviceWorker' in navigator)) return null;
    async function install() {
        if (prompt) {
            setPrompt(undefined);
            try {
                await prompt.prompt();
                return;
            } catch {
                /* Browser may have withdrawn the prompt. */
            }
        }
        help.current?.showModal();
    }
    return (
        <>
            <button
                className="install quiet"
                aria-label="Install app — TracePilot"
                title="Install TracePilot"
                onClick={install}
            >
                <Icon name="install" />
                <span>Install app</span>
            </button>
            <dialog ref={help} aria-labelledby="install-heading">
                <form method="dialog">
                    <h2 id="install-heading">Install TracePilot</h2>
                    <p>
                        In your browser menu, choose <strong>Install app</strong> or{' '}
                        <strong>Add to Home Screen</strong>. On iPhone or iPad, open the Share menu in Safari.
                    </p>
                    <p>
                        If neither option appears, use this page in your browser. After the first online load
                        you can reopen the app and preview a capture summary offline. Live checks and AI need
                        internet access.
                    </p>
                    <button className="primary">Got it</button>
                </form>
            </dialog>
        </>
    );
}
