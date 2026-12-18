import { memo, useRef, useSyncExternalStore } from 'react';

const actions = {
    donation: {
        label: 'Support this project',
        detail: 'Choose your amount on NOWPayments. The recipient is Dreamwebapp.',
        icon: 'M20.5 5.5a5.4 5.4 0 0 0-7.6 0l-.9.9-.9-.9a5.4 5.4 0 0 0-7.6 7.6L12 21l8.5-7.9a5.4 5.4 0 0 0 0-7.6Z',
    },
    repository: {
        label: 'Star on GitHub',
        detail: 'Help others discover this project by giving it a star on GitHub.',
        icon: 'm12 2 3.1 6.4 7 1-5.1 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5.1-5 7-1Z',
    },
};

const offlineMessage = 'Go online to open these links.';

function subscribe(notify: () => void) {
    window.addEventListener('online', notify);
    window.addEventListener('offline', notify);
    return () => {
        window.removeEventListener('online', notify);
        window.removeEventListener('offline', notify);
    };
}

type Action = keyof typeof actions;
type Links = NonNullable<typeof __PROJECT_LINKS__>;

function ActionLabel({ action }: { action: Action }) {
    const { icon, label } = actions[action];
    return (
        <>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
                <path d={icon} />
            </svg>
            {label}
        </>
    );
}

export const ProjectSupport = /* @__PURE__ */ memo(function ProjectSupport({ links }: { links: Links }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);

    function link(action: Action, detailed = false) {
        const { detail } = actions[action];
        const href = links[action];
        if (!href) return null;
        return (
            <a
                className={'support-action ' + action}
                href={online ? href : undefined}
                aria-disabled={!online || undefined}
                role={online ? undefined : 'link'}
                title={online ? 'Opens in a new tab' : offlineMessage}
                target="_blank"
                rel="noopener noreferrer"
            >
                <ActionLabel action={action} />
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24">
                    <path d="M6 18 18 6M7 6h11v11" />
                </svg>
                {detailed && <span>{detail}</span>}
            </a>
        );
    }

    return (
        <div className="project-support">
            {links.donation && (
                <button
                    type="button"
                    className="support-action donation"
                    aria-haspopup="dialog"
                    onClick={(event) => {
                        event.currentTarget.focus();
                        dialog.current?.showModal();
                    }}
                >
                    <ActionLabel action="donation" />
                </button>
            )}
            {link('repository')}
            {!online && <p role="status">{offlineMessage}</p>}
            <dialog ref={dialog} aria-labelledby="support-title" aria-describedby="support-intro">
                <form method="dialog">
                    <header>
                        <h2 id="support-title">Support Independent Innovation</h2>
                        <button aria-label="Close support dialog">×</button>
                    </header>
                    <p id="support-intro">
                        Help maintain TracePilot’s network checks and improve Wireshark capture analysis.
                    </p>
                    {link('repository', true)}
                    {link('donation', true)}
                    {!online && <p role="status">{offlineMessage}</p>}
                    <p>
                        Contributions are optional and don’t guarantee features or services.
                        All tools remain available without donating.
                    </p>
                    <button>Not now</button>
                </form>
            </dialog>
        </div>
    );
});
