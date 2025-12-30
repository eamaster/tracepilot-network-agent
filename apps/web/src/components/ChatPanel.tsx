import React, { useState } from 'react';
import { sendChatMessage, getReport, type ChatResponse } from '../lib/api';
import { EvidencePanel } from './EvidencePanel';

export function ChatPanel() {
    const [symptom, setSymptom] = useState('');
    const [loading, setLoading] = useState(false);
    const [result, setResult] = useState<ChatResponse | null>(null);
    const [error, setError] = useState<string | null>(null);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!symptom.trim()) {
            return;
        }

        setLoading(true);
        setError(null);
        setResult(null);

        try {
            const response = await sendChatMessage(symptom);
            setResult(response);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'An error occurred');
        } finally {
            setLoading(false);
        }
    };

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

                    {result && (
                        <div className="results">
                            <div className="messages">
                                <h2>Diagnostic Log</h2>
                                {result.messages.map((msg, idx) => (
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

                {/* Right panel: Evidence */}
                {result && (
                    <div className="evidence-panel-container">
                        <EvidencePanel evidence={result.evidence} />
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
