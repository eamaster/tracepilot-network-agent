import { useEffect, useRef, useState } from 'react';
import type { WorkerHealth } from '@tracepilot/shared';
import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
import { Icon } from './Icon';

function MessageText({ text }: { text: string }) {
    return (
        <p className="message">
            {text
                .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
                .map((piece, i) =>
                    piece.startsWith('**') && piece.endsWith('**') ? (
                        <strong key={i}>{piece.slice(2, -2)}</strong>
                    ) : piece.startsWith('`') && piece.endsWith('`') ? (
                        <code key={i}>{piece.slice(1, -1)}</code>
                    ) : (
                        piece
                    ),
                )}
        </p>
    );
}

export function AgentChatPane({
    session: s,
    health,
}: {
    session: DiagnosticSession;
    health?: WorkerHealth | null;
}) {
    const { messages, phase, draft } = s.state;
    const [text, setText] = useState(''),
        [quote, setQuote] = useState<string>();
    const [atEnd, setAtEnd] = useState(true);
    const transcript = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    const waiting = phase === 'running';
    const disabled = s.busy || !s.online || !health?.aiAvailable || !!s.state.confirmation;
    function latest() {
        const el = transcript.current;
        if (el) el.scrollTop = el.scrollHeight;
    }
    useEffect(() => {
        if (atEnd) latest();
    }, [messages, draft, atEnd, s.view]);
    function send() {
        if (disabled || !text.trim()) return;
        setAtEnd(true);
        void s.ask(text, quote);
        setText('');
        setQuote(undefined);
    }
    const status = !s.online
        ? 'Offline'
        : health === undefined
          ? 'Checking availability…'
          : health?.aiAvailable
            ? 'Workers AI'
            : 'AI unavailable';
    return (
        <section className="copilot panel" aria-label="AI copilot">
            <header className="pane-head">
                <div className="check-icon">
                    <Icon name="spark" size={22} />
                </div>
                <h2>AI copilot</h2>
                <small title={health?.aiModel ?? undefined}>{status}</small>
            </header>
            <div
                className="transcript"
                role="log"
                aria-label="Conversation"
                ref={transcript}
                onScroll={(e) => {
                    const el = e.currentTarget;
                    setAtEnd(el.scrollHeight - el.scrollTop - el.clientHeight < 48);
                }}
            >
                {!messages.length && (
                    <section className="prompts">
                        <h3>{waiting ? 'Waiting for evidence…' : 'Ask about this run'}</h3>
                        <p>
                            {waiting
                                ? 'Questions will appear when checks finish.'
                                : !s.online
                                  ? 'Reconnect to ask a question.'
                                  : health && !health.aiAvailable
                                    ? 'You can still read the results and run extended checks.'
                                    : 'Choose a question or describe what you see on your device.'}
                        </p>
                        {!waiting &&
                            health?.aiAvailable &&
                            s.diagnosis.questions.map((q) => (
                                <button key={q} disabled={disabled} onClick={() => s.ask(q)}>
                                    {q}
                                    <Icon name="arrow" size={16} />
                                </button>
                            ))}
                    </section>
                )}
                {messages.map((msg, i) => (
                    <article key={i} className={'bubble ' + msg.role}>
                        <small>{msg.role === 'user' ? 'You' : 'TracePilot'}</small>
                        {msg.quote && <blockquote>{msg.quote}</blockquote>}
                        <MessageText text={msg.content} />
                        {msg.role === 'assistant' && (
                            <button
                                className="quiet"
                                onClick={() => {
                                    setQuote(msg.content.slice(0, 120));
                                    input.current?.focus();
                                }}
                            >
                                Reply
                            </button>
                        )}
                    </article>
                ))}
                {phase === 'asking' &&
                    (draft ? (
                        <MessageText text={draft} />
                    ) : (
                        <p className="loading">Reviewing the evidence…</p>
                    ))}
            </div>
            {!atEnd && (
                <button className="latest" onClick={latest}>
                    Latest reply ↓
                </button>
            )}
            <form
                className="chat-compose"
                onSubmit={(e) => {
                    e.preventDefault();
                    send();
                }}
            >
                {quote && (
                    <button
                        type="button"
                        onClick={() => setQuote(undefined)}
                        aria-label="Remove quoted message"
                    >
                        <span>{quote}</span>
                        <Icon name="close" />
                    </button>
                )}
                <div>
                    <textarea
                        rows={1}
                        ref={input}
                        value={text}
                        disabled={disabled}
                        aria-label="Ask a follow-up"
                        placeholder="Ask a follow-up…"
                        maxLength={1000 - (quote ? quote.length + 20 : 0)}
                        onChange={(e) => setText(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                send();
                            }
                        }}
                    />
                    <button
                        type="submit"
                        className="primary"
                        aria-label="Send question"
                        disabled={disabled || !text.trim()}
                    >
                        <Icon name="send" />
                    </button>
                </div>
            </form>
        </section>
    );
}
