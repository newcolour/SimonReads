const NAMED_ENTITIES: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    rsquo: '’',
    lsquo: '‘',
    rdquo: '”',
    ldquo: '“',
    mdash: '—',
    ndash: '–',
    hellip: '…',
    laquo: '«',
    raquo: '»',
    copy: '©',
    reg: '®',
    trade: '™',
    bull: '•',
    middot: '·',
    euro: '€',
    pound: '£',
};

const MAX_CACHE_ENTRIES = 5000;
const cleanTextCache = new Map<string, string>();

/**
 * Decode named & numeric HTML entities and strip HTML tags without allocating DOM nodes.
 */
export function cleanTextFast(input?: string): string {
    if (!input) return '';
    const cached = cleanTextCache.get(input);
    if (cached !== undefined) {
        return cached;
    }

    const stripped = input
        .replace(/<[^>]*>/g, ' ')
        .replace(/&#(\d+);/g, (_m, dec) => {
            const code = Number.parseInt(dec, 10);
            if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ' ';
            try {
                return String.fromCodePoint(code);
            } catch {
                return ' ';
            }
        })
        .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
            const code = Number.parseInt(hex, 16);
            if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ' ';
            try {
                return String.fromCodePoint(code);
            } catch {
                return ' ';
            }
        })
        .replace(/&([a-zA-Z]+);/g, (full, name) => {
            const replacement = NAMED_ENTITIES[name.toLowerCase()];
            return replacement !== undefined ? replacement : full;
        })
        .replace(/\s+/g, ' ')
        .trim();

    if (cleanTextCache.size >= MAX_CACHE_ENTRIES) {
        // Evict oldest quarter of entries in insertion order
        const deleteCount = Math.floor(MAX_CACHE_ENTRIES / 4);
        let removed = 0;
        for (const key of cleanTextCache.keys()) {
            cleanTextCache.delete(key);
            removed++;
            if (removed >= deleteCount) break;
        }
    }
    cleanTextCache.set(input, stripped);
    return stripped;
}

/**
 * Extract the first usable image URL from an article's HTML body without DOM parsing.
 */
export function extractFirstImageUrl(html?: string): string | undefined {
    if (!html) return undefined;
    const imgRegex = /<img\b[^>]*\b(?:src|data-src)=["']([^"']+)["'][^>]*>/gi;
    let match: RegExpExecArray | null;
    while ((match = imgRegex.exec(html)) !== null) {
        const src = match[1]?.trim();
        if (!src) continue;
        const lower = src.toLowerCase();
        if (lower.startsWith('data:image/gif')) continue;
        if (
            lower.includes('pixel') ||
            lower.includes('tracking/') ||
            lower.includes('1x1') ||
            lower.includes('spacer') ||
            lower.includes('feeds.feedburner.com/~')
        ) {
            continue;
        }
        return src;
    }
    return undefined;
}
