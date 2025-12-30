import type { IdentityPayload } from '../schemas/evidence.js';

/**
 * Identity normalization: merge IPinfo, Team Cymru, and RIPEstat data
 */

interface IPInfoResponse {
    ip: string;
    city?: string;
    region?: string;
    country?: string;
    loc?: string; // "lat,lon"
    org?: string; // "AS15169 Google LLC"
}

interface CymruResponse {
    asn?: number;
    prefix?: string;
    country?: string;
    registry?: string;
    allocated?: string;
    asName?: string;
}

interface RIPEStatResponse {
    data?: {
        asns?: Array<{ asn: number; holder?: string }>;
        prefix?: string;
        location?: { country?: string };
    };
}

export function mergeIdentityData(
    ipinfoData: IPInfoResponse | null,
    cymruData: CymruResponse | null,
    ripestatData: RIPEStatResponse | null,
    ip: string
): IdentityPayload {
    const provenance: Record<string, string> = {};
    let degraded = false;

    // Parse geo from IPInfo
    const geo: IdentityPayload['geo'] = {};
    if (ipinfoData) {
        if (ipinfoData.city) {
            geo.city = ipinfoData.city;
            provenance.city = 'IPInfo';
        }
        if (ipinfoData.region) {
            geo.region = ipinfoData.region;
            provenance.region = 'IPInfo';
        }
        if (ipinfoData.country) {
            geo.country = ipinfoData.country;
            provenance.country = 'IPInfo';
        }
        if (ipinfoData.loc) {
            const [lat, lon] = ipinfoData.loc.split(',').map(Number);
            geo.lat = lat;
            geo.lon = lon;
            provenance.coordinates = 'IPInfo';
        }
    }

    // Parse ASN from multiple sources
    const asn: IdentityPayload['asn'] = {};

    // IPInfo ASN (from org field: "AS15169 Google LLC")
    if (ipinfoData?.org) {
        const match = ipinfoData.org.match(/AS(\d+)\s*(.*)/);
        if (match) {
            asn.number = parseInt(match[1], 10);
            asn.name = match[2].trim();
            provenance.asn = 'IPInfo';
        }
    }

    // Team Cymru ASN (more authoritative for ASN mapping)
    if (cymruData?.asn) {
        asn.number = cymruData.asn;
        provenance.asn = provenance.asn ? `${provenance.asn}, Cymru` : 'Cymru';
        if (cymruData.asName) {
            asn.name = cymruData.asName;
            provenance.asnName = 'Cymru';
        }
    } else if (cymruData !== null && !cymruData.asn) {
        // Cymru was queried but failed
        degraded = true;
    }

    // RIPEstat ASN (additional context)
    if (ripestatData?.data?.asns?.[0]) {
        const ripeAsn = ripestatData.data.asns[0];
        if (!asn.number) {
            asn.number = ripeAsn.asn;
            provenance.asn = 'RIPEstat';
        }
        if (ripeAsn.holder && !asn.org) {
            asn.org = ripeAsn.holder;
            provenance.asnOrg = 'RIPEstat';
        }
    }

    // Prefix
    let prefix: string | undefined;
    if (cymruData?.prefix) {
        prefix = cymruData.prefix;
        provenance.prefix = 'Cymru';
    } else if (ripestatData?.data?.prefix) {
        prefix = ripestatData.data.prefix;
        provenance.prefix = 'RIPEstat';
    }

    return {
        ip,
        geo: Object.keys(geo).length > 0 ? geo : undefined,
        asn: Object.keys(asn).length > 0 ? asn : undefined,
        prefix,
        provenance,
        degraded,
    };
}
