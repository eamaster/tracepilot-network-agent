import type { DiagnosticSession } from '../hooks/useDiagnosticSession';
function MarkdownText({ content }: { content: string }) {
    // Convert markdown to HTML
    const renderMarkdown = (text: string) => {
        return (
            text
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                // Bold: **text** -> <strong>text</strong>
                .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
                // Inline code: `text` -> <code>text</code>
                .replace(/`(.+?)`/g, '<code>$1</code>')
                // Line breaks
                .replace(/\n/g, '<br/>')
        );
    };

    return <span dangerouslySetInnerHTML={{ __html: renderMarkdown(content) }} />;
}

export function AgentChatPane({ session, model }: { session: DiagnosticSession; model?: string | null }) {
    const {
        dispatch,
        inputRef,
        onSendMessage,
        conversationContainerRef,
        conversationEndRef,
        handleScroll,
        isNearBottom,
        jumpToLatest,
        getDerivedStatus,
        confirmingId,
        handleConfirmFromCard,
        handleCancelFromCard,
    } = session;
    const { conversationHistory, draftAssistant, replyTo, notice, phase, composerText } = session.state;
    return (
        <section className="conversation-container">
            <header className="pane-head">
                <div className="symbol">✧</div>
                <div>
                    <h2>AI Copilot</h2>
                    <small>{model || 'Troubleshooting assistant'}</small>
                </div>
            </header>
            <div className="chat-transcript" ref={conversationContainerRef} onScroll={handleScroll}>
                {conversationHistory.map((item, idx) => {
                    if (item.kind === 'text') {
                        return (
                            <div key={idx} className={`message-bubble ${item.role}`}>
                                <div className="message-header">
                                    {item.role === 'assistant' ? 'TracePilot' : 'You'} •{' '}
                                    {new Date(item.timestamp).toLocaleTimeString()}
                                </div>
                                {item.replyTo && (
                                    <div
                                        className="reply-indicator clickable"
                                        onClick={() => {
                                            const el = document.getElementById(item.replyTo!.id);
                                            if (el)
                                                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                        }}
                                    >
                                        ↩ Replying to: "{item.replyTo.excerpt}"
                                    </div>
                                )}
                                <div className="message-content">
                                    <MarkdownText content={item.content} />
                                </div>
                                {item.role === 'assistant' && (
                                    <button
                                        className="reply-action"
                                        onClick={() => {
                                            const excerpt =
                                                item.content.slice(0, 120).trim() +
                                                (item.content.length > 120 ? '...' : '');
                                            dispatch({
                                                type: 'SET_REPLY_TO',
                                                replyTo: {
                                                    id: `msg-${idx}`,
                                                    timestamp: item.timestamp,
                                                    excerpt,
                                                },
                                            });
                                        }}
                                        id={`msg-${idx}`}
                                    >
                                        ↩ Reply
                                    </button>
                                )}
                            </div>
                        );
                    } else if (item.kind === 'confirmation') {
                        return (
                            <div key={item.id} className="confirmation-card" id={item.id}>
                                <div className="confirmation-header">
                                    <strong>Deep Diagnostics Request</strong>
                                    <span
                                        className={`status-badge status-${getDerivedStatus(item).toLowerCase()}`}
                                    >
                                        {getDerivedStatus(item)}
                                    </span>
                                </div>
                                <div className="confirmation-body">
                                    <p>{item.reason}</p>
                                    <div className="tools-list">
                                        <strong>Tools:</strong> {item.tools.join(', ')}
                                    </div>
                                    {item.estimatedCost && (
                                        <div className="estimated-cost">
                                            Est. cost: {item.estimatedCost}
                                        </div>
                                    )}
                                    {item.progress && (
                                        <div className="progress-list">
                                            {Object.entries(item.progress).map(([tool, status]) => (
                                                <div key={tool} className="progress-item-container">
                                                    <div className="progress-item">
                                                        <span>{tool}:</span>
                                                        <span className={`status-${status}`}>{status}</span>
                                                    </div>
                                                    {item.toolNotes?.[tool] && (
                                                        <div className="tool-note">
                                                            {item.toolNotes[tool]}
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    {item.status === 'pending' && (
                                        <div className="confirmation-buttons">
                                            <button
                                                className="confirm-btn"
                                                disabled={confirmingId === item.id}
                                                onClick={() => handleConfirmFromCard(item.id, item.tools)}
                                            >
                                                {confirmingId === item.id
                                                    ? '⏳ Starting...'
                                                    : '✅ Confirm & Run'}
                                            </button>
                                            <button
                                                className="cancel-btn"
                                                onClick={() => handleCancelFromCard(item.id)}
                                            >
                                                ❌ Cancel
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    }
                    return null;
                })}

                {/* Show draft assistant message while streaming */}
                {draftAssistant && (
                    <div className="message-bubble assistant draft">
                        <div className="message-header">TracePilot • Streaming...</div>
                        <div className="message-content">
                            <MarkdownText content={draftAssistant} />
                        </div>
                    </div>
                )}

                <div ref={conversationEndRef} />
            </div>

            {/* v6: Jump to Latest button - shown when user scrolls up */}
            {!isNearBottom && (
                <button className="jump-to-latest" onClick={jumpToLatest}>
                    ↓ Jump to Latest
                </button>
            )}

            {/* Reply Chip - shown when replying */}
            {replyTo && (
                <div className="reply-chip">
                    <span>
                        ↩ Replying to message from {new Date(replyTo.timestamp).toLocaleTimeString()}
                    </span>
                    <button
                        className="reply-chip-clear"
                        onClick={() => dispatch({ type: 'SET_REPLY_TO', replyTo: null })}
                    >
                        ✕
                    </button>
                </div>
            )}

            {/* Notice Display */}
            {notice && <div className="notice-banner">{notice}</div>}

            <div className="prompts">
                {['Explain DNS results', 'Check IPv6', 'Why did HTTP redirect?'].map((text) => (
                    <button disabled={phase !== 'ready'} key={text} onClick={() => onSendMessage(text)}>
                        {text}
                    </button>
                ))}
            </div>
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    onSendMessage();
                }}
                className={`composer-container ${phase === 'running_playbook' || phase === 'running_agent' || phase === 'running_deep' || phase === 'awaiting_confirmation' ? 'disabled' : ''}`}
            >
                <input
                    ref={inputRef}
                    type="text"
                    value={composerText}
                    onChange={(e) => dispatch({ type: 'SET_COMPOSER_TEXT', text: e.target.value })}
                    placeholder={
                        phase === 'awaiting_confirmation'
                            ? 'Confirm or cancel the deep test request above…'
                            : phase === 'running_deep'
                              ? 'Deep diagnostics running...'
                              : phase === 'idle'
                                ? 'Enter a domain, IP, or URL...'
                                : 'Ask a follow-up or request deeper checks...'
                    }
                    className="composer-input"
                    disabled={
                        phase === 'running_playbook' ||
                        phase === 'running_agent' ||
                        phase === 'running_deep' ||
                        phase === 'awaiting_confirmation'
                    }
                />
                <button
                    type="submit"
                    className="composer-submit"
                    disabled={
                        phase === 'running_playbook' ||
                        phase === 'running_agent' ||
                        phase === 'running_deep' ||
                        phase === 'awaiting_confirmation' ||
                        !composerText.trim()
                    }
                >
                    {phase.startsWith('running') || phase === 'running_deep' ? 'Processing...' : 'Send'}
                </button>
            </form>
        </section>
    );
}
