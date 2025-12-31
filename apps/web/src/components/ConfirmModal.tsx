import React from 'react';

interface ConfirmModalProps {
    tools: string[];
    estimatedCost?: string;
    reason: string;
    onConfirm: () => void;
    onCancel: () => void;
}

export function ConfirmModal({ tools, estimatedCost, reason, onConfirm, onCancel }: ConfirmModalProps) {
    return (
        <div className="modal-overlay" onClick={onCancel}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
                <h2>🔐 Deep Test Confirmation Required</h2>
                <p className="reason">{reason}</p>

                <div className="tool-list">
                    <h3>Tools to run:</h3>
                    <ul>
                        {tools.map((tool) => (
                            <li key={tool}>
                                <strong>{formatToolName(tool)}</strong>
                            </li>
                        ))}
                    </ul>
                </div>

                {estimatedCost && (
                    <div className="cost-estimate">
                        <strong>Estimated cost:</strong> {estimatedCost}
                    </div>
                )}

                <div className="warning">
                    ⚠️ Deep tests may take 2-5 minutes to complete and cannot be cancelled once started.
                </div>

                <div className="modal-actions">
                    <button onClick={onConfirm} className="confirm-btn">
                        ✅ Confirm & Run
                    </button>
                    <button onClick={onCancel} className="cancel-btn">
                        ❌ Cancel
                    </button>
                </div>
            </div>
        </div>
    );
}

function formatToolName(tool: string): string {
    return tool.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
