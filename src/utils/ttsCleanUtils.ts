/**
 * Sanitizes markdown content for Text-to-Speech (TTS) audio playback.
 * 
 * Removes:
 * - "To know more" / "Per saperne di più" related articles blocks
 * - Source reference links at the end of stories
 * - Raw URLs (http/https/www)
 * - Markdown image tags
 * - Markdown link formatting (keeping only the anchor text)
 * - Markdown structural formatting (headings, asterisks, bullets, dividers, blockquotes)
 * 
 * Preserves the actual prose and readable text for smooth, natural voice reading.
 */
export function cleanTextForTTS(markdown: string): string {
    if (!markdown) return '';

    let text = markdown;

    // 1. Remove "To know more" / "Per saperne di più" / "Per approfondire" sections
    // and all their bullet lists until the next section heading (## or #) or divider or EOF
    text = text.replace(
        /(?:\n|^)[ \t]*(?:\*\*|#{1,3}\s*|\b)(?:To know more|Per saperne di più|Per approfondire|Related articles|Related stories|Articoli correlati)[:\s*]*[\s\S]*?(?=(?:\n[ \t]*#{1,3}\s|\n[ \t]*---|\n[ \t]*\*\*\*|$))/gi,
        '\n'
    );

    // 2. Remove source attribution lines at the end of stories (e.g. "- [Source](url)" or "Source: [Source](url)")
    text = text.replace(/^\s*[-*•]?\s*(?:Source|Fonte|Origine|Riferimento)?[:\s]*\[[^\]\n]+\]\(https?:\/\/[^\s\)\n]+\)\s*$/gim, '');
    text = text.replace(/^\s*[-*•]?\s*(?:Source|Fonte|Origine|Riferimento)?[:\s]*https?:\/\/[^\s\)\n]+\s*$/gim, '');

    // 3. Remove leftover SEARCH_QUERY instructions if any leaked
    text = text.replace(/^\s*SEARCH_QUERY:.*$/gim, '');

    // 4. Remove markdown images: ![alt](url) -> empty
    text = text.replace(/!\[[^\]]*\]\([^\)]+\)/g, '');

    // 5. Convert markdown links into their plain anchor text: [Anchor](url) -> Anchor
    text = text.replace(/\[([^\]]+)\]\([^\)]+\)/g, '$1');

    // 6. Remove any remaining raw URLs (http://..., https://..., www....)
    text = text.replace(/(?:https?:\/\/|www\.)[^\s\)]+/gi, '');

    // 7. Strip HTML tags
    text = text.replace(/<[^>]+>/g, ' ');

    // 8. Clean markdown formatting syntax
    text = text
        .replace(/^#{1,6}\s+/gm, '')       // Heading marks (#, ##, etc.)
        .replace(/[*_~`]/g, '')            // Bold, italics, strikethrough, backticks
        .replace(/^\s*[-*•]\s+/gm, '')     // List bullet symbols
        .replace(/^\s*>\s+/gm, '')         // Blockquote markers
        .replace(/---+|\*\*\*+/g, '');     // Horizontal lines

    // 9. Normalize multiple spaces and whitespace
    return text.replace(/\s+/g, ' ').trim();
}

export const READER_PROSE_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, pre';

export interface ReaderTTSSegment {
    text: string;
    blockIndex: number; // -1 for title, 0..N-1 for leaf prose elements in .article-content
}

const SPEAKABLE_CHAR_REGEX = /[a-zA-Z0-9\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF]/;
const MAX_TTS_SEGMENT_LENGTH = 3000;

function normalizeSpokenParagraph(raw: string): string {
    if (!raw) return '';
    const cleaned = raw
        .replace(/(?:https?:\/\/|www\.)[^\s\)]+/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
    return SPEAKABLE_CHAR_REGEX.test(cleaned) ? cleaned : '';
}

function splitLongSpokenParagraph(text: string, maxLength: number = MAX_TTS_SEGMENT_LENGTH): string[] {
    if (text.length <= maxLength) {
        return [text];
    }

    const sentences = text.split(/(?<=[.!?])\s+/);
    const chunks: string[] = [];
    let current = '';

    for (const sentence of sentences) {
        if ((current ? `${current} ${sentence}` : sentence).length <= maxLength) {
            current = current ? `${current} ${sentence}` : sentence;
        } else {
            if (current) {
                chunks.push(current);
                current = '';
            }
            if (sentence.length > maxLength) {
                const words = sentence.split(' ');
                let wordChunk = '';
                for (const word of words) {
                    if ((wordChunk ? `${wordChunk} ${word}` : word).length <= maxLength) {
                        wordChunk = wordChunk ? `${wordChunk} ${word}` : word;
                    } else {
                        if (wordChunk) chunks.push(wordChunk);
                        wordChunk = word;
                    }
                }
                if (wordChunk) current = wordChunk;
            } else {
                current = sentence;
            }
        }
    }

    if (current) {
        chunks.push(current);
    }

    return chunks;
}

/**
 * Check if an HTML element is a leaf prose block (contains no nested prose blocks).
 */
export function isLeafProseElement(el: Element): boolean {
    return !el.querySelector(READER_PROSE_SELECTOR);
}

/**
 * Extract structured, speakable segments from a Reader View title + sanitized HTML,
 * preserving mapping back to leaf prose blocks for highlighting.
 */
export function extractReaderSegmentsForTTS(title: string, html: string): ReaderTTSSegment[] {
    const segments: ReaderTTSSegment[] = [];
    const normalizedTitle = normalizeSpokenParagraph(title);

    if (normalizedTitle) {
        for (const chunk of splitLongSpokenParagraph(normalizedTitle)) {
            segments.push({ text: chunk, blockIndex: -1 });
        }
    }

    if (!html) {
        return segments;
    }

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    // Strip non-prose elements
    doc.querySelectorAll(
        'script, style, noscript, svg, iframe, button, nav, footer, figcaption, .partial-content-badge'
    ).forEach(el => el.remove());

    const allBlocks = Array.from(doc.querySelectorAll(READER_PROSE_SELECTOR));
    const leafBlocks = allBlocks.filter(isLeafProseElement);

    let bodyCount = 0;
    let lastAdded = '';

    leafBlocks.forEach((el, idx) => {
        const text = normalizeSpokenParagraph(el.textContent || '');
        if (!text) return;
        if (text === normalizedTitle && bodyCount === 0) return;
        if (text === lastAdded) return;

        lastAdded = text;
        bodyCount++;
        for (const chunk of splitLongSpokenParagraph(text)) {
            segments.push({ text: chunk, blockIndex: idx });
        }
    });

    // Fallback for articles using <div> / <br> instead of <p> tags
    if (bodyCount === 0 && doc.body) {
        doc.body.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
        const rawText = doc.body.textContent || '';
        const lines = rawText.split(/\n+/);
        for (const line of lines) {
            const text = normalizeSpokenParagraph(line);
            if (!text) continue;
            if (text === normalizedTitle && bodyCount === 0) continue;
            if (text === lastAdded) continue;

            lastAdded = text;
            bodyCount++;
            for (const chunk of splitLongSpokenParagraph(text)) {
                segments.push({ text: chunk, blockIndex: -2 });
            }
        }
    }

    return segments;
}

/**
 * Extract clean speakable paragraphs from a Reader View article title + HTML.
 */
export function extractReaderParagraphsForTTS(title: string, html: string): string[] {
    return extractReaderSegmentsForTTS(title, html).map(s => s.text);
}
