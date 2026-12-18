import { ProjectSupport } from './ProjectSupport';

export function Footer() {
    return (
        <footer className="footer">
            <div className="footer-content">
                <div>
                    <strong>TracePilot</strong> · Diagnostic Agent
                    <p>Cloudflare Radar data used under CC BY-NC 4.0 license.</p>
                </div>
                {__PROJECT_LINKS__ && <ProjectSupport links={__PROJECT_LINKS__} />}
            </div>
        </footer>
    );
}
