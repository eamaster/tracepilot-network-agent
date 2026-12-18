/** Keep the original path for an explicit URL. A hostname such as httpbin.org still needs a scheme. */
export function targetURL(target: string) {
    return new URL(target.includes('://') ? target : 'https://' + target);
}

export function parseTarget(symptom: string): string | null {
    const explicit = symptom.match(/\b[a-z][\w+.-]*:\/\/[^\s]+/i)?.[0];
    const value =
        explicit ??
        symptom.match(
            /\b(?:(?:[a-z0-9-]+\.)+[a-z]{2,}|(?:\d{1,3}\.){3}\d{1,3})\b(?::\d+)?(?:\/[^\s]*)?/i,
        )?.[0];
    if (!value) return null;
    try {
        const url = targetURL(value);
        if (
            !['http:', 'https:'].includes(url.protocol) ||
            url.username ||
            url.password ||
            !url.hostname.includes('.')
        )
            return null;
        if (explicit || url.port || value.includes('/')) {
            url.hash = '';
            return url.href;
        }
        return url.hostname;
    } catch {
        return null;
    }
}
