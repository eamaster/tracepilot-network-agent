import type { Run } from '@tracepilot/shared';
export function DiagnosticSummaryCard({ summary }: { summary: NonNullable<Run['summary']> }) {
    return (
        <article className="summary">
            <h2>Diagnostic summary</h2>
            <div className="findings">
                {[
                    ['Findings', summary.whatFound],
                    ['Next steps', summary.nextSteps],
                ].map(([title, items]) => (
                    <section key={String(title)}>
                        <h3>{title}</h3>
                        <ul>
                            {(items as string[]).map((s, i) => (
                                <li key={i}>{s}</li>
                            ))}
                        </ul>
                    </section>
                ))}
            </div>
            <details>
                <summary>Checks performed ({summary.whatChecked.length})</summary>
                <ul>
                    {summary.whatChecked.map((s, i) => (
                        <li key={i}>{s}</li>
                    ))}
                </ul>
            </details>
        </article>
    );
}
