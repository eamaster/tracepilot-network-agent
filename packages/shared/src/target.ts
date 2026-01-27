/**
 * Parse target (domain, IP, or URL) from symptom text
 * Used by both web UI and worker for consistent target extraction
 */
export function parseTarget(symptom: string): string | null {
    // Look for URL pattern
    const urlMatch = symptom.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
        return urlMatch[0];
    }

    // Look for domain pattern
    const domainMatch = symptom.match(/\b([a-z0-9-]+\.)+[a-z]{2,}\b/i);
    if (domainMatch) {
        return domainMatch[0];
    }

    // Look for IP pattern
    const ipMatch = symptom.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    if (ipMatch) {
        return ipMatch[0];
    }

    return null;
}
