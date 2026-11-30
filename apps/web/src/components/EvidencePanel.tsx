import {Observation} from './capture/Observation';
import { useState } from 'react';
import type { EvidenceCard } from '@tracepilot/shared';

interface EvidencePanelProps {
    evidence: EvidenceCard[];
}

export function EvidencePanel({ evidence }: EvidencePanelProps) {
    const [activeTab, setActiveTab] = useState(0);

    if (evidence.length === 0) {
        return (
            <div className="evidence-panel">
                <h2>Evidence</h2>
                <p>No evidence collected yet.</p>
            </div>
        );
    }

    const activeCard = evidence[activeTab];

    return (
        <div className="evidence-panel">
            <h2>Evidence ({evidence.length})</h2>

            {/* Tabs */}
            <div className="evidence-tabs">
                {evidence.map((card, index) => (
                    <button
                        key={card.id}
                        className={`evidence-tab ${activeTab === index ? 'active' : ''} evidence-tab-${card.type}`}
                        onClick={() => setActiveTab(index)}
                    >
                        <span className="tab-type">{card.type.toUpperCase()}</span>
                        <span className={`tab-confidence confidence-${card.confidence}`}>
                            {card.confidence}
                        </span>
                    </button>
                ))}
            </div>

            {/* Active card content */}
            <div className={`evidence-card-content evidence-${activeCard.type}`}>
                <h3>{activeCard.title}</h3><Observation card={activeCard}/>

                <div className="evidence-meta">
                    <span className={`confidence confidence-${activeCard.confidence}`}>
                        Confidence: {activeCard.confidence.toUpperCase()}
                    </span>
                    <span className="timestamp">{new Date(activeCard.timestamp).toLocaleTimeString()}</span>
                </div>

                {activeCard.notes && (
                    <div className="evidence-notes">
                        <strong>Notes:</strong> {activeCard.notes}
                    </div>
                )}

                <div className="evidence-sources">
                    <strong>Sources:</strong>
                    <ul>
                        {activeCard.sources.map((source, idx) => (
                            <li key={idx}>{source.provider}</li>
                        ))}
                    </ul>
                </div>

                <details className="evidence-payload" open>
                    <summary>View Details</summary>
                    <pre>{JSON.stringify(activeCard.payload, null, 2)}</pre>
                </details>
            </div>
        </div>
    );
}
