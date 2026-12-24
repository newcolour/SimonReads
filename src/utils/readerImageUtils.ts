export interface EmbeddedMediaItem {
    url: string;
    caption?: string;
    credit?: string;
    alt?: string;
}

export interface EmbeddedMediaData {
    byCaption: Map<string, string>;
    orderedBodyImages: EmbeddedMediaItem[];
}

export interface NormalizeReaderImagesOptions {
    baseUrl?: string;
    embeddedMedia?: EmbeddedMediaData;
}

const SINGLE_URL_LAZY_ATTRS = [
    'data-src',
    'data-lazy-src',
    'data-original',
    'data-lazy',
    'data-orig-file',
    'data-large-file',
    'data-medium-file',
    'data-full-src',
    'data-hi-res-src',
    'data-src-large',
    'data-src-medium',
    'data-image',
    'data-image-src',
    'data-img-src',
    'data-img-url',
    'data-url',
    'data-actualsrc',
    'data-delayed-url',
    'data-echo',
    'data-unveil',
    'data-gl-src',
] as const;

const SRCSET_ATTRS = ['data-srcset', 'data-lazy-srcset', 'srcset'] as const;

const CONTAINER_LAZY_ATTRS = [
    'data-src',
    'data-image',
    'data-url',
    'data-original',
    'data-bg',
    'data-background-image',
] as const;

const PLACEHOLDER_KEYWORDS = [
    'placeholder',
    'image-placeholders',
    'spacer',
    '1x1',
    'pixel',
    'blank',
    'loading',
    'transparent',
    'lazy-placeholder',
] as const;

export function normalizeCaptionKey(text: string): string {
    if (!text) return '';
    let normalized = text
        .replace(/\u00a0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    // Strip trailing "credit ..." suffix only when preceded by caption text
    const creditMatch = normalized.match(/^(.+?)\s+\bcredit\s*[:.]?\s*.*$/i);
    if (creditMatch && creditMatch[1].trim().length >= 5) {
        normalized = creditMatch[1].trim();
    }

    // Trim leading/trailing punctuation and whitespace
    normalized = normalized.replace(/^[\s"'.,;:!?()[\]{}\-–—]+|[\s"'.,;:!?()[\]{}\-–—]+$/g, '');
    return normalized;
}

export function isPlaceholderImageUrl(url: string | null | undefined): boolean {
    if (!url) return true;
    const trimmed = url.trim();
    if (trimmed.length < 10) return true;

    const lower = trimmed.toLowerCase();
    if (lower.startsWith('data:image/')) {
        if (lower.startsWith('data:image/svg') || lower.startsWith('data:image/gif')) {
            return true;
        }
        if (lower.startsWith('data:image/png') && trimmed.length < 400) {
            return true;
        }
        // Real proxied jpeg, webp, avif, or larger png data URLs are NOT placeholders
        return false;
    }

    return PLACEHOLDER_KEYWORDS.some(keyword => lower.includes(keyword));
}

export function isValidImageSrc(url: string | null | undefined): boolean {
    if (!url) return false;
    const trimmed = url.trim();
    if (isPlaceholderImageUrl(trimmed)) return false;

    const lower = trimmed.toLowerCase();
    return (
        lower.startsWith('http://') ||
        lower.startsWith('https://') ||
        lower.startsWith('data:image/')
    );
}

export function resolveImageUrl(rawUrl: string | null | undefined, baseUrl?: string): string {
    if (!rawUrl) return '';
    let trimmed = rawUrl.trim();
    // Strip matching surrounding quotes
    if (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
        trimmed = trimmed.slice(1, -1).trim();
    }
    if (!trimmed) return '';

    const lower = trimmed.toLowerCase();
    if (
        lower.startsWith('javascript:') ||
        lower.startsWith('about:') ||
        lower.startsWith('vbscript:') ||
        lower.startsWith('blob:')
    ) {
        return '';
    }

    if (lower.startsWith('data:image/')) {
        return isPlaceholderImageUrl(trimmed) ? '' : trimmed;
    }

    if (lower.startsWith('data:')) {
        return '';
    }

    try {
        if (trimmed.startsWith('//')) {
            if (baseUrl) {
                return new URL(trimmed, baseUrl).href;
            }
            return new URL(`https:${trimmed}`).href;
        }

        if (lower.startsWith('http://') || lower.startsWith('https://')) {
            return new URL(trimmed).href;
        }

        if (baseUrl) {
            return new URL(trimmed, baseUrl).href;
        }
    } catch {
        return '';
    }

    return '';
}

interface SrcsetCandidate {
    url: string;
    width: number;
    density: number;
    hasDescriptor: boolean;
}

function isAsciiWhitespace(ch: string): boolean {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function selectBestCandidate(candidates: SrcsetCandidate[]): string {
    if (candidates.length === 0) return '';

    const withWidth = candidates.filter(c => c.width > 0);
    if (withWidth.length > 0) {
        const upTo2000 = withWidth.filter(c => c.width <= 2000);
        if (upTo2000.length > 0) {
            upTo2000.sort((a, b) => b.width - a.width);
            return upTo2000[0].url;
        }
        withWidth.sort((a, b) => a.width - b.width);
        return withWidth[0].url;
    }

    const withDensity = candidates.filter(c => c.density > 0);
    if (withDensity.length > 0) {
        withDensity.sort((a, b) => b.density - a.density);
        return withDensity[0].url;
    }

    return candidates[0].url;
}

/**
 * WHATWG-style srcset parser that preserves commas inside URLs (e.g. Substack, Cloudinary, imgix).
 */
export function parseBestSrcsetUrl(srcset: string, baseUrl?: string): string {
    if (!srcset) return '';

    const candidates: SrcsetCandidate[] = [];
    const input = srcset.trim();
    const len = input.length;
    let i = 0;

    while (i < len) {
        // Skip leading ASCII whitespace and commas
        while (i < len && (isAsciiWhitespace(input[i]) || input[i] === ',')) {
            i++;
        }
        if (i >= len) break;

        // Read URL token up to ASCII whitespace
        const urlStart = i;
        while (i < len && !isAsciiWhitespace(input[i])) {
            i++;
        }
        let rawUrl = input.slice(urlStart, i);

        // Skip whitespace after URL
        while (i < len && isAsciiWhitespace(input[i])) {
            i++;
        }

        // Case 1: URL ended with a trailing comma (no descriptor)
        if (rawUrl.endsWith(',')) {
            rawUrl = rawUrl.replace(/,+$/, '');
            // Handle rare malformed no-space separators like "https://a.jpg,https://b.jpg" or "https://a.jpg,//b.jpg"
            const splitParts = rawUrl.split(/,(?=https?:\/\/|\/\/)/i);
            for (const part of splitParts) {
                const resolved = resolveImageUrl(part, baseUrl);
                if (resolved && !isPlaceholderImageUrl(resolved)) {
                    candidates.push({ url: resolved, width: 0, density: 0, hasDescriptor: false });
                }
            }
            continue;
        }

        // Read descriptor up to next comma
        const descStart = i;
        let inParens = false;
        while (i < len) {
            const ch = input[i];
            if (ch === '(') inParens = true;
            else if (ch === ')') inParens = false;
            else if (ch === ',' && !inParens) {
                i++;
                break;
            }
            i++;
        }
        const descriptor = input.slice(descStart, i).replace(/,+$/, '').trim();

        // Handle rare no-space comma-separated URLs with no descriptor
        const rawParts = descriptor
            ? [rawUrl]
            : rawUrl.split(/,(?=https?:\/\/|\/\/)/i);

        let width = 0;
        let density = 0;
        let hasDescriptor = false;

        if (descriptor) {
            const wMatch = descriptor.match(/^(\d+)w$/i);
            const xMatch = descriptor.match(/^([\d.]+)x$/i);
            if (wMatch) {
                width = parseInt(wMatch[1], 10);
                hasDescriptor = true;
            } else if (xMatch) {
                density = parseFloat(xMatch[1]);
                hasDescriptor = true;
            }
        }

        for (const part of rawParts) {
            const resolved = resolveImageUrl(part, baseUrl);
            if (resolved && !isPlaceholderImageUrl(resolved)) {
                candidates.push({ url: resolved, width, density, hasDescriptor });
            }
        }
    }

    return selectBestCandidate(candidates);
}

function extractBalancedJsonObject(source: string, startBraceIndex: number): string | null {
    if (startBraceIndex < 0 || source[startBraceIndex] !== '{') return null;
    let depth = 0;
    let inString = false;
    let stringChar = '';
    let escaped = false;

    for (let i = startBraceIndex; i < source.length; i++) {
        const ch = source[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === stringChar) {
                inString = false;
            }
            continue;
        }

        if (ch === '"' || ch === "'") {
            inString = true;
            stringChar = ch;
        } else if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0) {
                return source.slice(startBraceIndex, i + 1);
            }
        }
    }
    return null;
}

function extractCaptionText(node: any): string {
    if (!node) return '';
    if (typeof node === 'string') return node.trim();
    if (typeof node === 'object') {
        if (typeof node.text === 'string' && node.text.trim()) return node.text.trim();
        if (typeof node.content === 'string' && node.content.trim()) return node.content.trim();
        if (Array.isArray(node.content)) {
            return node.content
                .map((c: any) => extractCaptionText(c))
                .filter(Boolean)
                .join(' ')
                .trim();
        }
        if (typeof node.legacyHtmlCaption === 'string' && node.legacyHtmlCaption.trim()) {
            return node.legacyHtmlCaption.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }
    }
    return '';
}

function resolveApolloRef(node: any, initialState?: Record<string, any>): any {
    if (!node || typeof node !== 'object') return node;
    if (initialState) {
        const refKey = node.$ref || node.__ref || node.id;
        if (typeof refKey === 'string' && (node.$ref || node.__ref) && initialState[refKey]) {
            return initialState[refKey];
        }
        // Some Apollo payloads use { type: 'id', id: '...' }
        if (node.type === 'id' && typeof refKey === 'string' && initialState[refKey]) {
            return initialState[refKey];
        }
    }
    return node;
}

function pickBestNytRendition(obj: any, baseUrl?: string, initialState?: Record<string, any>): string {
    const resolvedObj = resolveApolloRef(obj, initialState);
    if (!resolvedObj || typeof resolvedObj !== 'object') return '';

    const rawRenditions: Array<{ url: string; width: number; height: number; name: string }> = [];

    const collectRenditions = (list: any[]) => {
        for (const item of list) {
            const r = resolveApolloRef(item, initialState);
            if (!r || typeof r !== 'object') continue;
            const rawUrl = r.url || r.src;
            if (typeof rawUrl !== 'string') continue;
            const url = resolveImageUrl(rawUrl, baseUrl);
            if (!url || isPlaceholderImageUrl(url)) continue;
            const width = typeof r.width === 'number' ? r.width : 0;
            const height = typeof r.height === 'number' ? r.height : 0;
            const name = typeof r.name === 'string' ? r.name : '';
            rawRenditions.push({ url, width, height, name });
        }
    };

    if (Array.isArray(resolvedObj.crops)) {
        for (const cropRef of resolvedObj.crops) {
            const crop = resolveApolloRef(cropRef, initialState);
            if (crop && Array.isArray(crop.renditions)) {
                collectRenditions(crop.renditions);
            }
        }
    }

    if (Array.isArray(resolvedObj.renditions)) {
        collectRenditions(resolvedObj.renditions);
    }

    if (rawRenditions.length === 0) return '';

    // Filter out tiny thumbnails when larger renditions exist
    const nonThumb = rawRenditions.filter(r => r.width === 0 || r.width >= 200);
    const pool = nonThumb.length > 0 ? nonThumb : rawRenditions;

    const scoreRendition = (r: { name: string; width: number; height: number }): number => {
        let score = 0;
        const lowerName = r.name.toLowerCase();
        if (lowerName.includes('jumbo') || lowerName.includes('articlelarge')) score += 300;
        else if (lowerName.includes('superjumbo') || lowerName.includes('master')) score += 250;
        else if (lowerName.includes('popup') || lowerName.includes('tmagarticle') || lowerName.includes('horizontal')) score += 150;

        if (r.width >= 700 && r.width <= 1600) {
            score += 500 + r.width / 10;
        } else if (r.width > 1600 && r.width <= 2048) {
            score += 400 + (2048 - r.width) / 10;
        } else if (r.width > 2048) {
            score += 200;
        } else if (r.width >= 200) {
            score += r.width / 4;
        }
        return score;
    };

    pool.sort((a, b) => scoreRendition(b) - scoreRendition(a));
    return pool[0].url;
}

function addCaptionMapping(byCaption: Map<string, string>, captionText: string | undefined, url: string): void {
    if (!captionText || !url) return;
    const key = normalizeCaptionKey(captionText);
    if (key.length >= 6 && !byCaption.has(key)) {
        byCaption.set(key, url);
    }
}

function buildMediaItemFromNytNode(
    rawNode: any,
    baseUrl?: string,
    initialState?: Record<string, any>
): EmbeddedMediaItem | null {
    const node = resolveApolloRef(rawNode, initialState);
    if (!node || typeof node !== 'object') return null;

    // NYT ImageBlock often nests the actual Image object under `media`
    const mediaObj = node.media ? resolveApolloRef(node.media, initialState) : node;
    const url =
        pickBestNytRendition(mediaObj, baseUrl, initialState) ||
        pickBestNytRendition(node, baseUrl, initialState);

    if (!url) return null;

    const caption =
        extractCaptionText(resolveApolloRef(node.caption, initialState)) ||
        extractCaptionText(resolveApolloRef(mediaObj?.caption, initialState)) ||
        (typeof node.legacyHtmlCaption === 'string' ? extractCaptionText(node.legacyHtmlCaption) : '') ||
        (typeof mediaObj?.legacyHtmlCaption === 'string' ? extractCaptionText(mediaObj.legacyHtmlCaption) : '');

    const credit =
        (typeof node.credit === 'string' ? node.credit.trim() : '') ||
        (typeof mediaObj?.credit === 'string' ? mediaObj.credit.trim() : '');

    const alt =
        (typeof node.altText === 'string' ? node.altText.trim() : '') ||
        (typeof mediaObj?.altText === 'string' ? mediaObj.altText.trim() : '') ||
        caption;

    return {
        url,
        caption: caption || undefined,
        credit: credit || undefined,
        alt: alt || undefined,
    };
}

function walkNytBodyBlocks(
    blocks: any,
    media: EmbeddedMediaData,
    seenUrls: Set<string>,
    baseUrl?: string,
    initialState?: Record<string, any>,
    depth: number = 0
): void {
    if (!blocks || depth > 8) return;

    if (Array.isArray(blocks)) {
        for (const item of blocks) {
            walkNytBodyBlocks(item, media, seenUrls, baseUrl, initialState, depth + 1);
        }
        return;
    }

    const node = resolveApolloRef(blocks, initialState);
    if (!node || typeof node !== 'object') return;

    const typename = typeof node.__typename === 'string' ? node.__typename : '';
    const isMediaBlock =
        typename === 'ImageBlock' ||
        typename === 'Image' ||
        Array.isArray(node.crops) ||
        Array.isArray(node.renditions) ||
        (node.media && typeof node.media === 'object');

    if (isMediaBlock) {
        const item = buildMediaItemFromNytNode(node, baseUrl, initialState);
        if (item) {
            addCaptionMapping(media.byCaption, item.caption, item.url);
            addCaptionMapping(media.byCaption, item.alt, item.url);
            if (!seenUrls.has(item.url)) {
                seenUrls.add(item.url);
                media.orderedBodyImages.push(item);
            }
        }
    }

    // Recurse into nested block containers (e.g. diptychs, grids, slides, story columns)
    const nestedKeys = ['content', 'images', 'slides', 'items', 'left', 'right', 'blocks'];
    for (const key of nestedKeys) {
        const child = node[key];
        if (child && typeof child === 'object') {
            walkNytBodyBlocks(child, media, seenUrls, baseUrl, initialState, depth + 1);
        }
    }
}

function walkGenericMediaTree(
    root: any,
    byCaption: Map<string, string>,
    baseUrl?: string,
    initialState?: Record<string, any>
): void {
    const visited = new WeakSet<object>();
    const stack: Array<{ value: any; depth: number }> = [{ value: root, depth: 0 }];

    while (stack.length > 0) {
        const current = stack.pop();
        if (!current || current.depth > 25) continue;
        const val = current.value;
        if (!val || typeof val !== 'object') continue;
        if (visited.has(val)) continue;
        visited.add(val);

        if (Array.isArray(val)) {
            for (let i = val.length - 1; i >= 0; i--) {
                const entry = val[i];
                if (entry && typeof entry === 'object') {
                    stack.push({ value: entry, depth: current.depth + 1 });
                }
            }
            continue;
        }

        // Check NYT-style media node with crops/renditions
        if (Array.isArray(val.crops) || Array.isArray(val.renditions) || val.media) {
            const item = buildMediaItemFromNytNode(val, baseUrl, initialState);
            if (item) {
                addCaptionMapping(byCaption, item.caption, item.url);
                addCaptionMapping(byCaption, item.alt, item.url);
            }
        }

        // Check generic { url/src/contentUrl, caption/description/alt } object
        const rawUrl = val.contentUrl || val.url || val.src;
        if (typeof rawUrl === 'string') {
            const resolved = resolveImageUrl(rawUrl, baseUrl);
            if (resolved && !isPlaceholderImageUrl(resolved)) {
                const cap =
                    extractCaptionText(val.caption) ||
                    (typeof val.description === 'string' ? val.description : '') ||
                    (typeof val.alt === 'string' ? val.alt : '');
                if (cap) {
                    addCaptionMapping(byCaption, cap, resolved);
                }
            }
        }

        for (const key of Object.keys(val)) {
            const child = val[key];
            if (child && typeof child === 'object') {
                stack.push({ value: child, depth: current.depth + 1 });
            }
        }
    }
}

/**
 * Extracts embedded media metadata from SSR scripts (NYT window.__preloadedData, __NEXT_DATA__, JSON-LD).
 * MUST be called BEFORE <script> tags are stripped from the document.
 */
export function extractEmbeddedMedia(doc: Document, baseUrl?: string): EmbeddedMediaData {
    const media: EmbeddedMediaData = {
        byCaption: new Map<string, string>(),
        orderedBodyImages: [],
    };
    const seenBodyUrls = new Set<string>();

    const scripts = Array.from(doc.querySelectorAll('script'));
    for (const script of scripts) {
        const text = script.textContent || '';
        if (!text.trim()) continue;

        try {
            // 1. NYT window.__preloadedData
            const preloadedMatch = text.match(/window\.__preloadedData\s*=\s*/);
            if (preloadedMatch && preloadedMatch.index !== undefined) {
                const braceIdx = text.indexOf('{', preloadedMatch.index + preloadedMatch[0].length);
                const rawObj = extractBalancedJsonObject(text, braceIdx);
                if (rawObj) {
                    const sanitizedJson = rawObj.replace(/(:\s*)undefined(?=\s*[,}\]])/g, '$1null');
                    const parsed = JSON.parse(sanitizedJson);
                    const initialData = parsed?.initialData;
                    const initialState = parsed?.initialState && typeof parsed.initialState === 'object'
                        ? parsed.initialState
                        : undefined;

                    const sprinkledContent = initialData?.data?.article?.sprinkledBody?.content;
                    const bodyContent = initialData?.data?.article?.body?.content;

                    if (sprinkledContent) {
                        walkNytBodyBlocks(sprinkledContent, media, seenBodyUrls, baseUrl, initialState);
                    }
                    if (bodyContent) {
                        walkNytBodyBlocks(bodyContent, media, seenBodyUrls, baseUrl, initialState);
                    }

                    if (initialData) {
                        walkGenericMediaTree(initialData, media.byCaption, baseUrl, initialState);
                    }
                    if (initialState) {
                        walkGenericMediaTree(initialState, media.byCaption, baseUrl, initialState);
                    }
                }
                continue;
            }

            // 2. Next.js __NEXT_DATA__
            if (script.getAttribute('id') === '__NEXT_DATA__') {
                const parsed = JSON.parse(text);
                walkGenericMediaTree(parsed, media.byCaption, baseUrl);
                continue;
            }

            // 3. JSON-LD ImageObject entries
            const typeAttr = (script.getAttribute('type') || '').toLowerCase();
            if (typeAttr === 'application/ld+json') {
                const parsed = JSON.parse(text);
                const collectLd = (node: any, depth: number = 0) => {
                    if (!node || typeof node !== 'object' || depth > 12) return;
                    if (Array.isArray(node)) {
                        for (const entry of node) collectLd(entry, depth + 1);
                        return;
                    }
                    const nodeType = node['@type'];
                    const isImageObj =
                        nodeType === 'ImageObject' ||
                        (Array.isArray(nodeType) && nodeType.includes('ImageObject'));
                    if (isImageObj) {
                        const rawUrl = node.url || node.contentUrl;
                        if (typeof rawUrl === 'string') {
                            const resolved = resolveImageUrl(rawUrl, baseUrl);
                            if (resolved && !isPlaceholderImageUrl(resolved)) {
                                const cap =
                                    extractCaptionText(node.caption) ||
                                    (typeof node.description === 'string' ? node.description : '');
                                addCaptionMapping(media.byCaption, cap, resolved);
                            }
                        }
                    }
                    for (const key of Object.keys(node)) {
                        const child = node[key];
                        if (child && typeof child === 'object') {
                            collectLd(child, depth + 1);
                        }
                    }
                };
                collectLd(parsed);
            }
        } catch {
            // Silently ignore malformed embedded scripts
        }
    }

    return media;
}

function isMediaElementPlaceholder(img: Element): boolean {
    const src = img.getAttribute('src') || '';
    return !isValidImageSrc(src);
}

function findCaptionMatch(byCaption: Map<string, string>, figcaption: Element | null): string {
    if (!figcaption || byCaption.size === 0) return '';

    const candidates: string[] = [];
    const firstSpan = figcaption.querySelector('span');
    if (firstSpan?.textContent) {
        candidates.push(firstSpan.textContent);
    }

    const fullText = figcaption.textContent || '';
    if (fullText.trim()) {
        candidates.push(fullText);
        const withoutCredit = fullText.replace(/\bcredit\s*[:.]?.*$/i, '').trim();
        if (withoutCredit && withoutCredit !== fullText.trim()) {
            candidates.push(withoutCredit);
        }
    }

    const normalizedCandidates = candidates
        .map(normalizeCaptionKey)
        .filter(k => k.length >= 6);

    // Exact match first
    for (const key of normalizedCandidates) {
        const hit = byCaption.get(key);
        if (hit) return hit;
    }

    // Substring match fallback for sufficiently long keys
    for (const key of normalizedCandidates) {
        if (key.length < 20) continue;
        for (const [mapKey, url] of byCaption.entries()) {
            if (mapKey.length >= 20 && (mapKey.includes(key) || key.includes(mapKey))) {
                return url;
            }
        }
    }

    return '';
}

function getBackgroundImageUrl(el: Element, baseUrl?: string): string {
    const style = el.getAttribute('style') || '';
    if (!style || !style.toLowerCase().includes('background')) return '';
    const match = style.match(/background(?:-image)?\s*:\s*[^;]*url\(\s*(['"]?)(.*?)\1\s*\)/i);
    if (!match || !match[2]) return '';
    const candidate = match[2].trim();
    if (candidate.toLowerCase().includes('gradient')) return '';
    const resolved = resolveImageUrl(candidate, baseUrl);
    return isValidImageSrc(resolved) ? resolved : '';
}

function hasDirectOrDescendantValidImg(el: Element): boolean {
    const imgs = el.querySelectorAll('img');
    for (const img of Array.from(imgs)) {
        if (isValidImageSrc(img.getAttribute('src'))) {
            return true;
        }
    }
    return false;
}

function getBestUrlFromPicture(picture: Element, baseUrl?: string): string {
    const sources = Array.from(picture.querySelectorAll('source'));
    const img = picture.querySelector('img');

    const regularCandidates: string[] = [];
    const smallScreenCandidates: string[] = [];

    for (const source of sources) {
        const mediaAttr = (source.getAttribute('media') || '').toLowerCase();
        const isSmallScreen = /max-width\s*:/i.test(mediaAttr);
        const bucket = isSmallScreen ? smallScreenCandidates : regularCandidates;

        for (const attr of SRCSET_ATTRS) {
            const val = source.getAttribute(attr);
            if (val) {
                const best = parseBestSrcsetUrl(val, baseUrl);
                if (best) bucket.push(best);
            }
        }

        for (const attr of ['data-src', 'src'] as const) {
            const val = source.getAttribute(attr);
            if (val) {
                const resolved = resolveImageUrl(val, baseUrl);
                if (isValidImageSrc(resolved)) bucket.push(resolved);
            }
        }
    }

    if (img) {
        for (const attr of SINGLE_URL_LAZY_ATTRS) {
            const val = img.getAttribute(attr);
            if (val) {
                const resolved = resolveImageUrl(val, baseUrl);
                if (isValidImageSrc(resolved)) regularCandidates.push(resolved);
            }
        }

        for (const attr of SRCSET_ATTRS) {
            const val = img.getAttribute(attr);
            if (val) {
                const best = parseBestSrcsetUrl(val, baseUrl);
                if (best) regularCandidates.push(best);
            }
        }

        const imgSrc = resolveImageUrl(img.getAttribute('src'), baseUrl);
        if (isValidImageSrc(imgSrc)) {
            regularCandidates.push(imgSrc);
        }
    }

    if (regularCandidates.length > 0) return regularCandidates[0];
    if (smallScreenCandidates.length > 0) return smallScreenCandidates[0];
    return '';
}

function parseNoscriptMediaNodes(doc: Document, noscript: Element): Element[] {
    const domNodes = Array.from(noscript.querySelectorAll('picture, img, amp-img'));
    if (domNodes.length > 0) {
        // Avoid returning <img> that is already inside a <picture> in the same list
        return domNodes.filter(el => !(el.tagName === 'IMG' && el.closest('picture')));
    }

    const rawText = noscript.textContent || '';
    if (!rawText || !/<(?:img|picture|amp-img)\b/i.test(rawText)) {
        return [];
    }

    const template = doc.createElement('template');
    template.innerHTML = rawText;
    const parsedNodes = Array.from(template.content.querySelectorAll('picture, img, amp-img'));
    return parsedNodes.filter(el => !(el.tagName === 'IMG' && el.closest('picture')));
}

export function normalizeReaderImages(doc: Document, options: NormalizeReaderImagesOptions = {}): void {
    const { baseUrl, embeddedMedia } = options;

    // 1. Unwrap <noscript> media elements
    Array.from(doc.querySelectorAll('noscript')).forEach(noscript => {
        const mediaNodes = parseNoscriptMediaNodes(doc, noscript);
        if (mediaNodes.length === 0) return;

        const parent = noscript.parentElement;
        if (!parent) return;

        // If an adjacent/sibling placeholder <img> exists in the parent, replace it
        const prevSibling = noscript.previousElementSibling;
        const placeholderImg =
            prevSibling && prevSibling.tagName === 'IMG' && isMediaElementPlaceholder(prevSibling)
                ? prevSibling
                : Array.from(parent.children).find(
                    child => child !== noscript && child.tagName === 'IMG' && isMediaElementPlaceholder(child)
                );

        if (placeholderImg) {
            const firstImported = doc.importNode(mediaNodes[0], true);
            placeholderImg.replaceWith(firstImported);
            noscript.remove();
            return;
        }

        const figureAncestor = noscript.closest('figure');
        const containerToCheck = figureAncestor || parent;
        const hasValidMedia =
            Array.from(containerToCheck.querySelectorAll('img')).some(
                img => !img.closest('noscript') && isValidImageSrc(img.getAttribute('src'))
            ) ||
            Array.from(containerToCheck.querySelectorAll('picture')).some(
                pic => !pic.closest('noscript')
            );

        if (!hasValidMedia) {
            const fragment = doc.createDocumentFragment();
            for (const node of mediaNodes) {
                fragment.appendChild(doc.importNode(node, true));
            }
            noscript.replaceWith(fragment);
        } else {
            noscript.remove();
        }
    });

    // 2. Convert <amp-img> to <img>
    Array.from(doc.querySelectorAll('amp-img')).forEach(ampImg => {
        const img = doc.createElement('img');
        for (const attr of ['src', 'srcset', 'data-src', 'data-srcset', 'alt', 'title', 'class'] as const) {
            const val = ampImg.getAttribute(attr);
            if (val !== null) {
                img.setAttribute(attr, val);
            }
        }
        ampImg.replaceWith(img);
    });

    // 3. Convert <picture> to <img> (no global hasProxiedImages skip)
    Array.from(doc.querySelectorAll('picture')).forEach(picture => {
        const innerImg = picture.querySelector('img');
        const innerSrc = innerImg?.getAttribute('src') || '';

        if (innerImg && innerSrc.toLowerCase().startsWith('data:image/') && !isPlaceholderImageUrl(innerSrc)) {
            innerImg.removeAttribute('srcset');
            innerImg.removeAttribute('sizes');
            picture.replaceWith(innerImg);
            return;
        }

        const bestUrl = getBestUrlFromPicture(picture, baseUrl);
        if (bestUrl) {
            const newImg = doc.createElement('img');
            newImg.setAttribute('src', bestUrl);
            if (innerImg) {
                const alt = innerImg.getAttribute('alt');
                const title = innerImg.getAttribute('title');
                const cls = innerImg.getAttribute('class');
                if (alt !== null) newImg.setAttribute('alt', alt);
                if (title !== null) newImg.setAttribute('title', title);
                if (cls !== null) newImg.setAttribute('class', cls);
            }
            picture.replaceWith(newImg);
        } else if (innerImg) {
            picture.replaceWith(innerImg);
        }
    });

    // 4. Normalize all <img> elements
    Array.from(doc.querySelectorAll('img')).forEach(img => {
        const rawCurrentSrc = img.getAttribute('src') || '';

        // Preserve already-proxied valid data:image/ URLs and strip srcset/sizes so Chromium won't override src
        if (rawCurrentSrc.toLowerCase().startsWith('data:image/') && !isPlaceholderImageUrl(rawCurrentSrc)) {
            img.removeAttribute('srcset');
            img.removeAttribute('sizes');
            return;
        }

        const resolvedCurrent = resolveImageUrl(rawCurrentSrc, baseUrl);
        const currentIsValid = isValidImageSrc(resolvedCurrent);

        let lazySrc = '';
        for (const attr of SINGLE_URL_LAZY_ATTRS) {
            const val = img.getAttribute(attr);
            if (!val) continue;
            const resolved = resolveImageUrl(val, baseUrl);
            if (isValidImageSrc(resolved)) {
                lazySrc = resolved;
                break;
            }
        }

        let hasDataSrcset = false;
        let hasAnySrcset = false;
        let bestSrcsetUrl = '';
        for (const attr of SRCSET_ATTRS) {
            const val = img.getAttribute(attr);
            if (!val) continue;
            hasAnySrcset = true;
            if (attr === 'data-srcset' || attr === 'data-lazy-srcset') {
                hasDataSrcset = true;
            }
            const candidate = parseBestSrcsetUrl(val, baseUrl);
            if (candidate && isValidImageSrc(candidate)) {
                bestSrcsetUrl = candidate;
                break;
            }
        }

        let finalSrc = '';
        if (lazySrc && (!currentIsValid || lazySrc !== resolvedCurrent)) {
            finalSrc = lazySrc;
        } else if (bestSrcsetUrl && (!currentIsValid || hasDataSrcset)) {
            finalSrc = bestSrcsetUrl;
        } else if (currentIsValid) {
            finalSrc = hasAnySrcset && bestSrcsetUrl ? bestSrcsetUrl : resolvedCurrent;
        } else if (bestSrcsetUrl) {
            finalSrc = bestSrcsetUrl;
        }

        if (finalSrc && isValidImageSrc(finalSrc)) {
            img.setAttribute('src', finalSrc);
            img.removeAttribute('srcset');
            img.removeAttribute('sizes');
        }
    });

    // 5. Hydrate media containers missing a valid <img>
    const usedUrls = new Set<string>();
    Array.from(doc.querySelectorAll('img')).forEach(img => {
        const src = img.getAttribute('src');
        if (src && isValidImageSrc(src)) {
            usedUrls.add(src);
        }
    });

    const orderedQueue = embeddedMedia?.orderedBodyImages || [];
    let orderedCursor = 0;

    const containers = Array.from(
        doc.querySelectorAll('figure, [itemtype*="ImageObject"], [itemprop="associatedMedia"]')
    );

    for (const el of containers) {
        if (hasDirectOrDescendantValidImg(el)) continue;

        const nestedFigure = el.querySelector('figure');
        if (nestedFigure && hasDirectOrDescendantValidImg(nestedFigure)) continue;

        const figcaption = el.querySelector('figcaption');
        const captionText = figcaption?.textContent?.trim() || '';
        let hydratedUrl = '';

        // a. Caption match in embeddedMedia.byCaption (highest-res NYT rendition)
        if (embeddedMedia && embeddedMedia.byCaption.size > 0) {
            const matched = findCaptionMatch(embeddedMedia.byCaption, figcaption);
            if (matched && isValidImageSrc(matched)) {
                hydratedUrl = matched;
            }
        }

        // b. Schema.org itemid attribute (e.g. NYT <figure itemid="https://static01.nyt.com/...">)
        if (!hydratedUrl) {
            const itemId =
                el.getAttribute('itemid') ||
                el.querySelector('[itemid]')?.getAttribute('itemid') ||
                '';
            const resolved = resolveImageUrl(itemId, baseUrl);
            if (isValidImageSrc(resolved)) {
                hydratedUrl = resolved;
            }
        }

        // c. Schema.org meta/link tags
        if (!hydratedUrl) {
            const metaEl = el.querySelector('meta[itemprop="url"], meta[itemprop="contentUrl"], link[itemprop="url"]');
            const metaVal = metaEl?.getAttribute('content') || metaEl?.getAttribute('href') || '';
            const resolved = resolveImageUrl(metaVal, baseUrl);
            if (isValidImageSrc(resolved)) {
                hydratedUrl = resolved;
            }
        }

        // d. Lazy attributes on container or lazy descendants
        if (!hydratedUrl) {
            const candidateEls = [
                el,
                ...Array.from(el.querySelectorAll('[data-testid="lazyimage-container"], [data-src], [data-bg], [data-image]')),
            ];
            for (const candidateEl of candidateEls) {
                for (const attr of CONTAINER_LAZY_ATTRS) {
                    const val = candidateEl.getAttribute(attr);
                    if (!val) continue;
                    const resolved = resolveImageUrl(val, baseUrl);
                    if (isValidImageSrc(resolved)) {
                        hydratedUrl = resolved;
                        break;
                    }
                }
                if (hydratedUrl) break;
            }
        }

        // e. Inline CSS background-image: url(...)
        if (!hydratedUrl) {
            const bgCandidates = [el, ...Array.from(el.querySelectorAll('div, span'))];
            for (const bgEl of bgCandidates) {
                const bgUrl = getBackgroundImageUrl(bgEl, baseUrl);
                if (bgUrl) {
                    hydratedUrl = bgUrl;
                    break;
                }
            }
        }

        // f. Ordered fallback from embeddedMedia.orderedBodyImages for explicit lazy media containers
        const isExplicitLazyMedia =
            el.querySelector('[data-testid="lazyimage-container"]') !== null ||
            (el.getAttribute('aria-label') || '').toLowerCase() === 'media';

        if (!hydratedUrl && isExplicitLazyMedia && orderedQueue.length > 0) {
            while (orderedCursor < orderedQueue.length) {
                const next = orderedQueue[orderedCursor++];
                if (next.url && isValidImageSrc(next.url) && !usedUrls.has(next.url)) {
                    hydratedUrl = next.url;
                    break;
                }
            }
        }

        if (hydratedUrl) {
            const newImg = doc.createElement('img');
            newImg.setAttribute('src', hydratedUrl);
            if (captionText) {
                newImg.setAttribute('alt', captionText);
            }

            const lazyContainer = el.querySelector('[data-testid="lazyimage-container"]');
            if (lazyContainer) {
                lazyContainer.replaceWith(newImg);
            } else if (figcaption && figcaption.parentElement === el) {
                el.insertBefore(newImg, figcaption);
            } else {
                el.insertBefore(newImg, el.firstChild);
            }
            usedUrls.add(hydratedUrl);
        }
    }

    // 6. Remove promotional/navigation overlay icons (VIDEO banners, etc.)
    Array.from(doc.querySelectorAll('img')).forEach(img => {
        const src = img.getAttribute('src') || '';
        const alt = img.getAttribute('alt') || '';
        if (
            src.includes('video-overlay') ||
            src.includes('icon-gn-video') ||
            alt.toUpperCase() === 'VIDEO'
        ) {
            const parent = img.parentElement;
            if (parent && parent.tagName !== 'FIGURE') {
                const hasOtherValidImg = Array.from(parent.querySelectorAll('img')).some(
                    other => other !== img && isValidImageSrc(other.getAttribute('src'))
                );
                if (!hasOtherValidImg) {
                    parent.remove();
                    return;
                }
            }
            img.remove();
        }
    });

    // 7. Remove truly broken NYT figure placeholders that have no valid img (including data:image/)
    // Run BEFORE stripping inner "Image" spans so empty <figure role="img"><span>Image</span></figure> is caught.
    Array.from(doc.querySelectorAll('figure, [role="img"]')).forEach(el => {
        const hasValidImg = hasDirectOrDescendantValidImg(el);
        if (!hasValidImg) {
            const textContent = el.textContent?.trim() || '';
            if (textContent.startsWith('Image') && textContent.length < 20) {
                el.remove();
            }
        }
    });

    // 8. Safely remove NYT-specific "Image" text labels/placeholders
    // CRITICAL: Never remove any element that wraps media (img, picture, video, svg, figure, figcaption)
    Array.from(doc.querySelectorAll('span, div, p')).forEach(el => {
        if (el.querySelector('img, picture, video, svg, figure, figcaption')) {
            return;
        }
        const text = el.textContent?.trim() || '';
        if (text === 'Image' || text === 'image') {
            const parent = el.parentElement;
            const isInFigure =
                parent?.tagName === 'FIGURE' ||
                parent?.parentElement?.tagName === 'FIGURE' ||
                parent?.classList.contains('image') ||
                el.classList.contains('visually-hidden') ||
                el.getAttribute('role') === 'img';
            if (isInFigure || el.classList.length > 0) {
                el.remove();
            }
        }
    });

    // 9. Remove other promotional elements by text content (guarded against deleting media wrappers)
    Array.from(doc.querySelectorAll('h2, h3, h4, p, span')).forEach(el => {
        if (el.querySelector('img, picture, figure')) {
            return;
        }
        const text = el.textContent?.trim() || '';
        if (text.length < 100) {
            if (
                text === 'I migliori video scelti dal nostro canale' ||
                text === 'VIDEO' ||
                text === 'FC Inter 1908'
            ) {
                el.remove();
            }
        }
    });
}

export function processReaderImagesHtml(html: string, options: NormalizeReaderImagesOptions = {}): string {
    if (!html) return '';
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    normalizeReaderImages(doc, options);
    return doc.body.innerHTML;
}
