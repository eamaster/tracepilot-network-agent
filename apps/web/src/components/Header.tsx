

export function Header() {
    return (
        <header className="header">
            <div className="header-content">
                <div className="logo-section">
                    <h1><span className="logo-icon">🛰️</span> TracePilot</h1>
                    <span className="subtitle">Network Troubleshooting Agent</span>
                </div>
                <div className="header-controls">
                    <div className="status-indicator">
                        <span className="status-dot"></span>
                        <span className="status-text">System Online</span>
                    </div>
                </div>
            </div>
        </header>
    );
}
