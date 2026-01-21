import { useState, useEffect, useRef } from 'react';
import { sendChatMessage, getReport, getRun, getTools, type ChatResponse, type ToolMeta, API_BASE_URL } from '../lib/api';
import { sendChatMessageStreaming, sendAgentMessageStreaming } from '../lib/sse-client';
import type { ChatEvent } from '@tracepilot/shared';
import { ConfirmModal } from './ConfirmModal';

export function ChatPanel() {
    const [symptom, setSymptom] = useState('');
    const [loading, setLoading] = useState(false);
    const [result, setResult] = useState<ChatResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const useStreaming = false; // Disable streaming for MVP
    const [currentRunId, setCurrentRunId] = useState<string | null>(null);
    const [streamingMessages, setStreamingMessages] = useState<Array<{ role: string; content: string; timestamp: string }>>([]);
    const [streamingEvidence, setStreamingEvidence] = useState<any[]>([]);
    const [deepToolsLoading, setDeepToolsLoading] = useState(false);

    // Agent mode state (multi-turn conversation)
    const [sessionId] = useState<string>(() => `session_${Date.now()}`);
    const [conversationHistory, setConversationHistory] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
    const [followUpMessage, setFollowUpMessage] = useState('');
    const [agentLoading, setAgentLoading] = useState(false);
    const [draftAssistant, setDraftAssistant] = useState<string>(''); // For incremental assistant rendering

    // Onboarding state
    const [tools, setTools] = useState<ToolMeta[]>([]);
    const [toolsLoading, setToolsLoading] = useState(true);
    const [toolsError, setToolsError] = useState<string | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    // Confirmation modal state
    const [showConfirmModal, setShowConfirmModal] = useState(false);
    const [confirmationData, setConfirmationData] = useState<{
        tools: string[];
        estimatedCost?: string;
        reason: string;
    } | null>(null);
    const [confirmContext, setConfirmContext] = useState<'playbook' | 'agent'>('playbook');
    const [lastUserMessage, setLastUserMessage] = useState<string>(''); // For agent confirmation resend

    // Left panel tab state
    type LeftTab = 'summary' | 'log' | 'actions';
    const [leftTab, setLeftTab] = useState<LeftTab>('summary');

    // Fetch tools on mount
    useEffect(() => {
        getTools()
            .then(setTools)
            .catch((err) => setToolsError(err instanceof Error ? err.message : 'Failed to load capabilities'))
            .finally(() => setToolsLoading(false));
    }, []);

    // Handle example chip click
    const handleExampleClick = (example: string) => {
        setSymptom(example);
        inputRef.current?.focus();
    };

    // Helper to format duration from ms
    const formatDuration = (ms: number): string => {
        const seconds = Math.floor(ms / 1000);
        const minutes = Math.floor(seconds / 60);
        if (minutes > 0) {
            const remainingSeconds = seconds % 60;
            return remainingSeconds > 0 ? `~${minutes}m ${remainingSeconds}s` : `~${minutes}m`;
        }
        return `~${seconds}s`;
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!symptom.trim()) {
            return;
        }

        setLoading(true);
        setError(null);
        setResult(null);
        setCurrentRunId(null);
        setStreamingMessages([]);
        setStreamingEvidence([]);
        setLeftTab(useStreaming ? 'log' : 'summary'); // Default to log for streaming, summary otherwise

        if (useStreaming) {
            try {
                // Streaming mode
                for await (const event of sendChatMessageStreaming(symptom)) {
                    handleStreamEvent(event);
                }
            } catch (err) {
                // Fallback to JSON mode
                console.warn('Streaming failed, falling back to JSON', err);
                try {
                    const response = await sendChatMessage(symptom);
                    setResult(response);
                } catch (jsonErr) {
                    setError(jsonErr instanceof Error ? jsonErr.message : 'Diagnostics failed');
                }
            } finally {
                setLoading(false);
            }
        } else {
            // Non-streaming mode (existing behavior)
            try {
                // Run playbook with sessionId for session seeding
                const response = await sendChatMessage(symptom, sessionId);
                setResult(response);
                // Store runId for deep diagnostics
                if (response.runId) {
                    setCurrentRunId(response.runId);
                }
            } catch (err) {
                setError(err instanceof Error ? err.message : 'An error occurred');
            } finally {
                setLoading(false);
            }
        }
    };

    function handleStreamEvent(event: ChatEvent) {
        if (event.type === 'run.started') {
            // Capture runId immediately
            setCurrentRunId(event.data.runId);
        } else if (event.type === 'assistant.delta') {
            // Append message incrementally
            setStreamingMessages((prev) => [
                ...prev,
                {
                    role: 'assistant',
                    content: event.data.text,
                    timestamp: new Date().toISOString(),
                },
            ]);
        } else if (event.type === 'tool.result') {
            // Add evidence card
            setStreamingEvidence((prev) => [...prev, event.data.evidence]);
        } else if (event.type === 'agent.summary') {
            // Finalize with summary
            setResult({
                runId: currentRunId || 'unknown',
                messages: streamingMessages,
                evidence: streamingEvidence,
                summary: event.data,
            });
            setLeftTab('summary'); // Switch to summary tab when complete
        } else if (event.type === 'agent.needs_confirmation') {
            // Handle deep tool confirmation request
            setShowConfirmModal(true);
            setConfirmationData({
                tools: event.data.tools,
                estimatedCost: event.data.estimatedCost,
                reason: event.data.reason,
            });
        } else if (event.type === 'error') {
            setError(event.data.message);
        }
    }

    const handleDownloadReport = async () => {
        if (!result) return;

        try {
            const runId = currentRunId || (result as any).runId || (result as any).id;
            if (!runId) throw new Error('Missing runId for report download');
            const markdown = await getReport(runId);
            const blob = new Blob([markdown], { type: 'text/markdown' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `tracepilot-report-${result.runId}.md`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to download report');
        }
    };

    const handleConfirm = async () => {
        if (!confirmationData) return;

        setShowConfirmModal(false);
        setLoading(true);

        // Route based on confirmation context
        if (confirmContext === 'playbook') {
            await handlePlaybookConfirm();
        } else {
            await handleAgentConfirm();
        }
    };

    const handlePlaybookConfirm = async () => {
        if (!confirmationData || !currentRunId) return;

        try {
            const response = await fetch(`${API_BASE_URL}/api/deep/confirm`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    runId: currentRunId,
                    sessionId: 'web_session',
                    tools: confirmationData.tools,
                    confirmed: true,
                }),
            });

            if (!response.ok) {
                // Parse error message from backend
                let errorMessage = 'Confirmation failed';
                try {
                    const errorData = await response.json();
                    if (errorData.error) {
                        errorMessage = errorData.error;
                        if (errorData.details) {
                            errorMessage += `: ${errorData.details}`;
                        }
                    }
                } catch {
                    // If parsing fails, use generic message
                }
                throw new Error(errorMessage);
            }

            // Immediately refresh to show synchronous deep tool results
            const updatedRun = await getRun(currentRunId);
            setResult({
                runId: updatedRun.id,
                messages: updatedRun.messages ?? [],
                evidence: updatedRun.evidence ?? [],
                summary: updatedRun.summary ?? { whatChecked: [], whatFound: [], nextSteps: [] },
            });

            // Start polling for async deep test results
            await pollRunUntilComplete(currentRunId);
        } catch (err) {
            // Preserve original error message from backend
            setError(err instanceof Error ? err.message : 'Failed to confirm deep tests');
        } finally {
            setLoading(false);
        }
    };

    const handleAgentConfirm = async () => {
        if (!confirmationData || !lastUserMessage) return;

        try {
            setAgentLoading(true);

            // Resend last user message with confirmed tools for agent
            const events = sendAgentMessageStreaming({
                sessionId,
                message: lastUserMessage,
                runId: currentRunId || undefined,
                confirmedTools: confirmationData.tools,
            });

            let assistantResponse = '';

            for await (const event of events) {
                if (event.type === 'assistant.delta') {
                    assistantResponse += event.data.text;
                } else if (event.type === 'tool.result') {
                    setStreamingEvidence((prev) => [...prev, event.data.evidence]);
                    if (result) {
                        setResult({
                            ...result,
                            evidence: [...result.evidence, event.data.evidence],
                        });
                    }
                } else if (event.type === 'error') {
                    setError(event.data.message);
                }
            }

            if (assistantResponse) {
                setConversationHistory((prev) => [...prev, { role: 'assistant', content: assistantResponse }]);
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Agent confirmation failed');
        } finally {
            setAgentLoading(false);
            setLoading(false);
        }
    };

    const handleCancelConfirm = () => {
        setShowConfirmModal(false);
        setConfirmationData(null);
        setLoading(false);
    };

    const pollRunUntilComplete = async (runId: string) => {
        const maxPolls = 60; // 5 minutes at 5-second intervals
        let attempts = 0;

        const interval = setInterval(async () => {
            attempts++;

            if (attempts > maxPolls) {
                clearInterval(interval);
                setError('Deep test timed out after 5 minutes');
                setLoading(false);
                return;
            }

            try {
                const run = await getRun(runId);

                // Check if all async jobs completed or timed out
                const allDone =
                    !run.asyncJobs ||
                    Object.values(run.asyncJobs).every(
                        (job: any) =>
                            job.status === 'completed' ||
                            job.status === 'timed_out' ||
                            job.status === 'failed'
                    );

                if (allDone) {
                    clearInterval(interval);
                    setResult({
                        runId: run.id,
                        messages: run.messages.length > 0 ? run.messages : streamingMessages,
                        evidence: run.evidence,
                        summary: run.summary,
                    });
                    setLoading(false);
                } else {
                    // Update streaming evidence with any new results
                    setStreamingEvidence(run.evidence);
                }
            } catch (err) {
                clearInterval(interval);
                setError('Failed to poll deep test status');
                setLoading(false);
            }
        }, 5000); // Poll every 5 seconds
    };

    // Handle Run Deep Diagnostics button click
    const handleDeepDiagnostics = async () => {
        if (!currentRunId) return;

        setDeepToolsLoading(true);

        try {
            // Fetch available deep tools from worker
            const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8787';
            const response = await fetch(`${API_BASE_URL}/api/tools`);

            if (!response.ok) {
                throw new Error('Failed to fetch tools');
            }

            const { tools } = await response.json();

            // Filter to deep tools only
            const deepTools = tools.filter((t: any) => t.category === 'deep');

            if (deepTools.length === 0) {
                setError('No deep diagnostic tools available');
                setDeepToolsLoading(false);
                return;
            }

            // Show confirmation modal with deep tools (playbook context)
            setConfirmContext('playbook');
            setConfirmationData({
                tools: deepTools.map((t: any) => t.name),
                reason: 'Run additional deep diagnostics to gather more evidence about the network issue.',
            });
            setShowConfirmModal(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load deep tools');
        } finally {
            setDeepToolsLoading(false);
        }
    };

    /**
     * Handle follow-up message submission (agent mode)
     */
    const handleFollowUpSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!followUpMessage.trim() || agentLoading) return;

        const userMessage = followUpMessage.trim();
        setFollowUpMessage('');
        setAgentLoading(true);
        setError(null);

        // Track message for potential confirmation resend
        setLastUserMessage(userMessage);

        // Add user message to conversation history
        setConversationHistory((prev) => [...prev, { role: 'user', content: userMessage }]);

        try {
            // Stream agent response
            const events = sendAgentMessageStreaming({
                sessionId,
                message: userMessage,
                runId: currentRunId || undefined,
            });

            let assistantResponse = '';
            setDraftAssistant(''); // Clear any previous draft

            for await (const event of events) {
                if (event.type === 'assistant.delta') {
                    assistantResponse += event.data.text;
                    setDraftAssistant(assistantResponse); // Update draft incrementally
                } else if (event.type === 'tool.result') {
                    // Add new evidence
                    setStreamingEvidence((prev) => [...prev, event.data.evidence]);
                    if (result) {
                        setResult({
                            ...result,
                            evidence: [...result.evidence, event.data.evidence],
                        });
                    }
                } else if (event.type === 'agent.needs_confirmation') {
                    // Handle deep tool confirmation (agent context)
                    setConfirmContext('agent');
                    setConfirmationData({
                        tools: event.data.tools,
                        estimatedCost: event.data.estimatedCost,
                        reason: event.data.reason,
                    });
                    setShowConfirmModal(true);
                } else if (event.type === 'error') {
                    setError(event.data.message);
                }
            }

            // Add assistant response to conversation history
            if (assistantResponse) {
                setConversationHistory((prev) => [...prev, { role: 'assistant', content: assistantResponse }]);
                setDraftAssistant(''); // Clear draft after saving to history
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Agent request failed');
        } finally {
            setAgentLoading(false);
        }
    };

    return (
        <div className="app">
            <header className="header">
                <h1>🛰️ TracePilot</h1>
                <p>Network Troubleshooting Agent</p>
            </header>

            <div className="main-container">
                {/* Left panel: Chat */}
                <div className="chat-panel">
                    {/* Onboarding section */}
                    {!result && (
                        <div className="onboarding">
                            <div className="onboarding-hero">
                                <h2>Diagnose domain, IP, or URL in one run</h2>
                                <p>Produces a summary + evidence tabs, with optional deep diagnostics.</p>
                            </div>

                            {/* Example chips */}
                            <div className="example-chips">
                                <button className="chip" onClick={() => handleExampleClick('google.com')}>
                                    google.com
                                </button>
                                <button className="chip" onClick={() => handleExampleClick('1.1.1.1')}>
                                    1.1.1.1
                                </button>
                                <button className="chip" onClick={() => handleExampleClick('https://example.com')}>
                                    https://example.com
                                </button>
                                <button className="chip" onClick={() => handleExampleClick('google.com slow in Asia')}>
                                    google.com slow in Asia
                                </button>
                            </div>

                            {/* Capabilities section */}
                            <details className="capabilities">
                                <summary>What TracePilot checks</summary>

                                {toolsLoading && (
                                    <div className="capabilities-loading">Loading available diagnostics...</div>
                                )}

                                {toolsError && (
                                    <div className="capabilities-error">
                                        <p>Failed to load capabilities: {toolsError}</p>
                                        <button
                                            className="retry-btn"
                                            onClick={() => {
                                                setToolsLoading(true);
                                                setToolsError(null);
                                                getTools()
                                                    .then(setTools)
                                                    .catch((err) => setToolsError(err instanceof Error ? err.message : 'Failed to load'))
                                                    .finally(() => setToolsLoading(false));
                                            }}
                                        >
                                            Retry
                                        </button>
                                    </div>
                                )}

                                {!toolsLoading && !toolsError && (
                                    <>
                                        {/* Default checks */}
                                        <div className="tool-category">
                                            <h4>Default checks</h4>
                                            <div className="tool-list">
                                                {tools.filter(t => t.category === 'default').map(tool => (
                                                    <div key={tool.name} className="tool-item">
                                                        <div className="tool-description">{tool.description}</div>
                                                        <div className="tool-meta">
                                                            <code>Tool ID: {tool.name}</code>
                                                            {tool.estimatedDuration && (
                                                                <span className="badge badge-duration">
                                                                    {formatDuration(tool.estimatedDuration)}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>

                                        {/* Deep diagnostics */}
                                        {tools.filter(t => t.category === 'deep').length > 0 && (
                                            <div className="tool-category">
                                                <h4>Deep diagnostics</h4>
                                                <div className="tool-list">
                                                    {tools.filter(t => t.category === 'deep').map(tool => (
                                                        <div key={tool.name} className="tool-item">
                                                            <div className="tool-description">{tool.description}</div>
                                                            <div className="tool-meta">
                                                                <code>Tool ID: {tool.name}</code>
                                                                {tool.requiresSecret && (
                                                                    <span className="badge badge-key">Requires key</span>
                                                                )}
                                                                {tool.estimatedDuration && (
                                                                    <span className="badge badge-duration">
                                                                        {formatDuration(tool.estimatedDuration)}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                                <p className="deep-note">
                                                    Deep diagnostics may require confirmation and optional API keys.
                                                </p>
                                            </div>
                                        )}
                                    </>
                                )}
                            </details>
                        </div>
                    )}

                    <form onSubmit={handleSubmit} className="chat-form">
                        <label htmlFor="symptom">Target (domain, IP, or URL)</label>
                        <input
                            id="symptom"
                            ref={inputRef}
                            type="text"
                            value={symptom}
                            onChange={(e) => setSymptom(e.target.value)}
                            placeholder="Enter a domain, IP, or URL…"
                            disabled={loading}
                            className="symptom-input"
                        />
                        <p className="helper-text">Enter a domain, IP, or URL. You can add context like "slow in Asia" or "packet loss".</p>
                        <button type="submit" disabled={loading} className="submit-btn">
                            {loading ? 'Diagnosing...' : 'Run Diagnostics'}
                        </button>
                    </form>

                    {error && (
                        <div className="error-box">
                            <strong>Error:</strong> {error}
                        </div>
                    )}

                    {/* Show streaming messages in real-time */}
                    {!result && streamingMessages.length > 0 && (
                        <div className="results">
                            <div className="messages">
                                <h2>Diagnostic Log (Streaming...)</h2>
                                {streamingMessages.map((msg, idx) => (
                                    <div key={idx} className="message">
                                        <pre>{msg.content}</pre>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Unified single panel with all tabs */}
                    {result && (
                        <div className="unified-results">
                            {/* Single tab bar with all tabs */}
                            <div className="unified-tabs">
                                {/* System tabs */}
                                <button
                                    className={`unified-tab ${leftTab === 'summary' ? 'active' : ''}`}
                                    onClick={() => setLeftTab('summary')}
                                >
                                    Summary
                                </button>
                                <button
                                    className={`unified-tab ${leftTab === 'log' ? 'active' : ''}`}
                                    onClick={() => setLeftTab('log')}
                                >
                                    Log
                                </button>
                                <button
                                    className={`unified-tab ${leftTab === 'actions' ? 'active' : ''}`}
                                    onClick={() => setLeftTab('actions')}
                                >
                                    Actions
                                </button>

                                {/* Evidence tabs */}
                                {result.evidence.map((card, idx) => (
                                    <button
                                        key={card.id}
                                        className={`unified-tab unified-tab-${card.type} ${leftTab === `evidence-${idx}` ? 'active' : ''
                                            }`}
                                        onClick={() => setLeftTab(`evidence-${idx}` as any)}
                                    >
                                        <span className="tab-type">{card.type.toUpperCase()}</span>
                                        <span className={`tab-badge confidence-${card.confidence}`}>
                                            {card.confidence}
                                        </span>
                                    </button>
                                ))}
                            </div>

                            {/* Tab content area */}
                            <div className="unified-content">
                                {/* Summary tab content */}
                                {leftTab === 'summary' && (
                                    <div className="summary-card">
                                        <h3>📋 Diagnostic Summary</h3>
                                        <div className="summary-grid">
                                            <div className="summary-item">
                                                <strong>What I checked:</strong>
                                                <ul>
                                                    {result.summary.whatChecked.map((item, i) => (
                                                        <li key={i}>{item}</li>
                                                    ))}
                                                </ul>
                                            </div>
                                            <div className="summary-item">
                                                <strong>What I found:</strong>
                                                <ul>
                                                    {result.summary.whatFound.map((item, i) => (
                                                        <li key={i}>{item}</li>
                                                    ))}
                                                </ul>
                                            </div>
                                        </div>

                                        <div className="next-steps-box">
                                            <strong>🚀 Recommended Next Steps:</strong>
                                            <ul>
                                                {result.summary.nextSteps.map((step, i) => (
                                                    <li key={i} className="next-step-item">
                                                        {step}
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    </div>
                                )}

                                {/* Log tab content */}
                                {leftTab === 'log' && (
                                    <div className="messages">
                                        <h2>Full Diagnostic Log</h2>
                                        {(result.messages.length > 0 ? result.messages : streamingMessages).map(
                                            (msg, idx) => (
                                                <div key={idx} className="message">
                                                    <div className="message-header">
                                                        Assistant • {new Date(msg.timestamp).toLocaleTimeString()}
                                                    </div>
                                                    <pre>{msg.content}</pre>
                                                </div>
                                            )
                                        )}
                                    </div>
                                )}

                                {/* Actions tab content */}
                                {leftTab === 'actions' && (
                                    <div className="actions">
                                        <h2>Actions</h2>
                                        <div className="action-buttons">
                                            <button onClick={handleDownloadReport} className="report-btn">
                                                📄 Download Report
                                            </button>
                                            <button onClick={() => setResult(null)} className="reset-btn">
                                                🔄 New Diagnostic
                                            </button>
                                            {currentRunId && (
                                                <button
                                                    onClick={handleDeepDiagnostics}
                                                    disabled={deepToolsLoading || loading}
                                                    className="deep-btn"
                                                >
                                                    {deepToolsLoading ? '⏳ Loading...' : '🔍 Run Deep Diagnostics'}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                )}

                                {/* Evidence card content */}
                                {result.evidence.map((card, idx) => {
                                    if (leftTab !== `evidence-${idx}`) return null;

                                    return (
                                        <div key={card.id} className={`evidence-card-content evidence-${card.type}`}>
                                            <h3>{card.title}</h3>

                                            <div className="evidence-meta">
                                                <span className={`confidence confidence-${card.confidence}`}>
                                                    Confidence: {card.confidence.toUpperCase()}
                                                </span>
                                                <span className="timestamp">
                                                    {new Date(card.timestamp).toLocaleTimeString()}
                                                </span>
                                            </div>

                                            {card.notes && (
                                                <div className="evidence-notes">
                                                    <strong>Notes:</strong> {card.notes}
                                                </div>
                                            )}

                                            <div className="evidence-sources">
                                                <strong>Sources:</strong>
                                                <ul>
                                                    {card.sources.map((source: any, sidx: number) => (
                                                        <li key={sidx}>{source.provider}</li>
                                                    ))}
                                                </ul>
                                            </div>

                                            <details className="evidence-payload" open>
                                                <summary>View Details</summary>
                                                <pre>{JSON.stringify(card.payload, null, 2)}</pre>
                                            </details>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Multi-turn conversation UI (agent mode) */}
            {result && (conversationHistory.length > 0 || draftAssistant) && (
                <div className="chat-transcript">
                    <h3 style={{ marginBottom: '0.5rem', fontSize: '1.1rem' }}>Conversation</h3>
                    {conversationHistory.map((msg, idx) => (
                        <div key={idx} className={`message-bubble ${msg.role}`}>
                            {msg.content}
                        </div>
                    ))}
                    {/* Show draft assistant message while streaming */}
                    {draftAssistant && (
                        <div className="message-bubble assistant" style={{ opacity: 0.8 }}>
                            {draftAssistant}
                        </div>
                    )}
                </div>
            )}

            {/* Follow-up input (shown after initial results) */}
            {result && (
                <form onSubmit={handleFollowUpSubmit} className="follow-up-container">
                    <input
                        type="text"
                        value={followUpMessage}
                        onChange={(e) => setFollowUpMessage(e.target.value)}
                        placeholder="Ask a follow-up or request deeper checks..."
                        className="follow-up-input"
                        disabled={agentLoading}
                    />
                    <button type="submit" className="follow-up-btn" disabled={agentLoading || !followUpMessage.trim()}>
                        {agentLoading ? 'Thinking...' : 'Send'}
                    </button>
                </form>
            )}

            <footer className="footer">
                <p>
                    <strong>Attribution:</strong> Cloudflare Radar data used under CC BY-NC 4.0 license.
                </p>
                <p>TracePilot is a demo/non-commercial project.</p>
            </footer>

            {/* Confirmation modal for deep tests */}
            {showConfirmModal && confirmationData && (
                <ConfirmModal
                    tools={confirmationData.tools}
                    estimatedCost={confirmationData.estimatedCost}
                    reason={confirmationData.reason}
                    onConfirm={handleConfirm}
                    onCancel={handleCancelConfirm}
                />
            )}
        </div>
    );
}
