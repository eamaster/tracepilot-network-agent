import { CONFIG } from '@tracepilot/shared';

/**
 * SSRF protection: block private IP ranges and validate URLs
 */

// IP range checker using CIDR notation
function ipToNumber(ip: string): number {
    return ip.split('.').reduce((acc, octet) => (acc << 8) + parseInt(octet, 10), 0) >>> 0;
}

function isIPv4InCIDR(ip: string, cidr: string): boolean {
    const [range, bits] = cidr.split('/');
    const mask = ~(2 ** (32 - parseInt(bits, 10)) - 1);
    return (ipToNumber(ip) & mask) === (ipToNumber(range) & mask);
}

function isPrivateIPv4(ip: string): boolean {
    // Check against all blocklists
    const allRanges = [
        ...CONFIG.SSRF_BLOCKLIST.IPV4_PRIVATE,
        ...CONFIG.SSRF_BLOCKLIST.IPV4_SPECIAL,
    ];

    return allRanges.some((cidr) => isIPv4InCIDR(ip, cidr));
}

function isPrivateIPv6(ip: string): boolean {
    // Simplified IPv6 private check
    const lower = ip.toLowerCase();

    // Check special addresses
    if (lower === '::1') return true; // Loopback
    if (lower.startsWith('fe80:')) return true; // Link-local
    if (lower.startsWith('fc00:') || lower.startsWith('fd00:')) return true; // ULA
    if (lower.startsWith('ff00:')) return true; // Multicast

    return false;
}

export function isPrivateIP(ip: string): boolean {
    if (ip.includes(':')) {
        return isPrivateIPv6(ip);
    }
    return isPrivateIPv4(ip);
}

/**
 * Validate and sanitize URL
 */
export function validateURL(input: string): { valid: boolean; url?: URL; error?: string } {
    try {
        const url = new URL(input);

        // Only allow http/https
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            return { valid: false, error: 'Only HTTP and HTTPS protocols are allowed' };
        }

        // Check for credentials in URL
        if (url.username || url.password) {
            return { valid: false, error: 'URLs with credentials are not allowed' };
        }

        return { valid: true, url };
    } catch {
        return { valid: false, error: 'Invalid URL format' };
    }
}

/**
 * Validate target (domain, IP, or URL)
 * For domains: will be resolved via DoH before making requests
 * For IPs: validate immediately
 */
export function validateTarget(target: string): { valid: boolean; error?: string } {
    // If it's a URL, validate it
    if (target.startsWith('http://') || target.startsWith('https://')) {
        const result = validateURL(target);
        if (!result.url) return { valid: false, error: result.error };
        return validateTarget(result.url.hostname.replace(/^\[|\]$/g, ''));
    }

    // If it's an IP, check if it's private
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(target)) {
        if (isPrivateIP(target)) {
            return { valid: false, error: 'Private IP addresses are not allowed' };
        }
    }

    // For IPv6
    if (target.includes(':') && target.split(':').length > 2) {
        if (isPrivateIP(target)) {
            return { valid: false, error: 'Private IPv6 addresses are not allowed' };
        }
    }

    return { valid: true };
}

/**
 * Resolve domain to IPs via DoH and validate
 * Returns the first public IP or error
 */
export async function resolveDomainSafe(domain: string): Promise<{ ip?: string; error?: string }> {
    try {
        // Use Cloudflare DoH to resolve
        const response = await fetch(
            `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=A`,
            {
                headers: { Accept: 'application/dns-json' },
                signal: AbortSignal.timeout(CONFIG.TIMEOUT.DNS_DOH),
            }
        );

        const data: any = await response.json();

        if (data.Status !== 0 || !data.Answer || data.Answer.length === 0) {
            return { error: 'Failed to resolve domain' };
        }

        // Find first public IP
        for (const answer of data.Answer) {
            if (answer.type === 1) {
                // A record
                const ip = answer.data;
                if (!isPrivateIP(ip)) {
                    return { ip };
                }
            }
        }

        return { error: 'Domain resolves to private IP (blocked)' };
    } catch (error) {
        return { error: 'DNS resolution failed' };
    }
}
