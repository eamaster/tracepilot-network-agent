import React from 'react';
import type { EvidenceCard } from '@tracepilot/shared';

interface EvidencePanelProps {
    evidence: EvidenceCard[];
}

export function EvidencePanel({ evidence }: EvidencePanelProps) {
    if (evidence.length === 0) {
        return (
            <div className="evidence-panel">
                <h2>Evidence</h2>
                <p>No evidence collected yet.</p>
            </div>
        );
    }

    return (
        <div className="evidence-panel">
            <h2>Evidence ({evidence.length})</h2>

            {evidence.map((card) => (
                <div key={card.id} className={`evidence-card evidence-${card.type}`}>
                    <h3>{card.title}</h3>

                    <div className="evidence-meta">
                        <span className={`confidence confidence-${card.confidence}`}>
                            Confidence: {card.confidence.toUpperCase()}
                        </span>
                        <span className="timestamp">{new Date(card.timestamp).toLocaleTimeString()}</span>
                    </div>

                    {card.notes && (
                        <div className="evidence-notes">
                            <strong>Notes:</strong> {card.notes}
                        </div>
                    )}

                    <div className="evidence-sources">
                        <strong>Sources:</strong>
                        <ul>
                            {card.sources.map((source, idx) => (
                                <li key={idx}>{source.provider}</li>
                            ))}
                        </ul>
                    </div>

                    <details className="evidence-payload">
                        <summary>View Details</summary>
                        <pre>{JSON.stringify(card.payload, null, 2)}</pre>
                    </details>
                </div>
            ))}
        </div>
    );
}
