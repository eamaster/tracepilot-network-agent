import React, { useState } from 'react';
import { sendChatMessage, getReport, type ChatResponse } from '../lib/api';
import { sendChatMessageStreaming } from '../lib/sse-client';
import type { ChatEvent } from '@tracepilot/shared';
import { EvidencePanel } from './EvidencePanel';

export function ChatPanel() {
    const [symptom, setSymptom] = useState('');
    const [loading, setLoading] = useState(false);
    const [result, setResult] = useState<ChatResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [useStreaming, setUseStreaming] = useState(true); // Default to streaming
    const [currentRunId, setCurrentRunId] = useState<string | null>(null);
    const [streamingMessages, setStreamingMessages] = useState<Array<{ role: string; content: string; timestamp: string }>>([]);
    const [streamingEvidence, setStreamingEvidence] = useState<any[]>([]);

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
                const response = await sendChatMessage(symptom);
                setResult(response);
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
        } else if (event.type === 'error') {
            setError(event.data.message);
        }
        // agent.needs_confirmation will be handled in Phase 4
    }

    const handleDownloadReport = async () => {
        if (!result) return;

        try {
            const markdown = await getReport(result.runId);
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
            alert('Failed to download report');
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
                    <form onSubmit={handleSubmit} className="chat-form">
                        <label htmlFor="symptom">Describe your network issue:</label>
                        <input
                            id="symptom"
                            type="text"
                            value={symptom}
                            onChange={(e) => setSymptom(e.target.value)}
                            placeholder="e.g., google.com not resolving, site down, slow in Asia"
                            disabled={loading}
                            className="symptom-input"
                        />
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

                    {result && (
                        <div className="results">
                            <div className="messages">
                                <h2>Diagnostic Log</h2>
                                {(result.messages.length > 0 ? result.messages : streamingMessages).map((msg, idx) => (
                                    <div key={idx} className="message">
                                        <pre>{msg.content}</pre>
                                    </div>
                                ))}
                            </div>

                            <div className="actions">
                                <button onClick={handleDownloadReport} className="report-btn">
                                    📄 Download Report
                                </button>
                                <button onClick={() => setResult(null)} className="reset-btn">
                                    🔄 New Diagnostic
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                {/* Right panel: Evidence (streaming or final) */}
                {(result || streamingEvidence.length > 0) && (
                    <div className="evidence-panel-container">
                        <EvidencePanel evidence={result ? result.evidence : streamingEvidence} />
                    </div>
                )}
            </div>

            <footer className="footer">
                <p>
                    <strong>Attribution:</strong> Cloudflare Radar data used under CC BY-NC 4.0 license.
                </p>
                <p>TracePilot is a demo/non-commercial project.</p>
            </footer>
        </div>
    );
}
