import type { Article, Feed } from '../types';
import { cleanTextFast, extractFirstImageUrl } from './textUtils';

const TRACKING_PARAMS = new Set([
    'fbclid',
    'gclid',
    'dclid',
    'mc_cid',
    'mc_eid',
    'ref',
    'ref_src',
    'source',
    's',
    'si',
    'igshid',
    'spm',
]);

export interface ReadStateEntry {
    key: string;
    feedId: string;
    isRead: boolean;
    isSaved?: boolean;
    explicit?: boolean;
    updatedAt: number;
}

/**
 * Normalize an article URL into a canonical comparison string so tracking params,
 * http/https differences, hashes, and trailing slashes do not break deduplication.
 */
export function canonicalizeUrl(url?: string): string {
    if (!url) return '';
    const trimmed = url.trim();
    if (!trimmed) return '';

    try {
        const parsed = new URL(trimmed);
        parsed.hash = '';
        if (parsed.protocol === 'http:') {
            parsed.protocol = 'https:';
        }
        parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
        if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
            parsed.pathname = parsed.pathname.slice(0, -1);
        }

        const keptParams: [string, string][] = [];
        parsed.searchParams.forEach((value, key) => {
            const lowerKey = key.toLowerCase();
            if (lowerKey.startsWith('utm_') || TRACKING_PARAMS.has(lowerKey)) {
                return;
            }
            keptParams.push([key, value]);
        });
        keptParams.sort((a, b) => a[0].localeCompare(b[0]));

        parsed.search = '';
        for (const [k, v] of keptParams) {
            parsed.searchParams.append(k, v);
        }

        return parsed.toString();
    } catch {
        return trimmed
            .replace(/^http:\/\//i, 'https://')
            .split('#')[0]
            .replace(/\/+$/, '')
            .toLowerCase();
    }
}

/**
 * Normalize an article title for fuzzy identity matching when GUID and URL both rotate.
 */
export function normalizeTitle(title?: string): string {
    if (!title) return '';
    const clean = cleanTextFast(title).toLowerCase();
    return clean
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Return ordered canonical identity keys for an article (most specific first).
 */
export function getArticleIdentityKeys(article: {
    id: string;
    feedId: string;
    guid?: string;
    link?: string;
    title?: string;
}): string[] {
    const keys: string[] = [];
    if (article.id) {
        keys.push(`id:${article.id}`);
    }
    if (article.guid && article.guid.trim() && article.guid !== article.id) {
        keys.push(`guid:${article.feedId}::${article.guid.trim()}`);
    }
    const canonLink = canonicalizeUrl(article.link);
    if (canonLink) {
        keys.push(`link:${article.feedId}::${canonLink}`);
    }
    const normTitle = normalizeTitle(article.title);
    if (normTitle.length >= 8) {
        keys.push(`title:${article.feedId}::${normTitle}`);
    }
    return keys;
}

/**
 * Strip `content` before keeping metadata in React state or the `articles` store.
 */
export function toArticleMetadata(article: Article): Article {
    if (article.content === undefined) {
        return article;
    }
    const { content: _body, ...meta } = article;
    return meta;
}

function getTimeMs(dateValue?: Date | string): number {
    if (!dateValue) return 0;
    const ms = dateValue instanceof Date ? dateValue.getTime() : new Date(dateValue).getTime();
    return Number.isFinite(ms) ? ms : 0;
}

export interface ReconcileInput {
    fetchedArticles: Article[];
    existingArticles: Article[];
    readStateMap: Map<string, ReadStateEntry>;
    feedsById: Map<string, Feed>;
    retentionDays: number;
    now?: number;
}

export interface ReconcileResult {
    finalArticles: Article[];
    newlyDiscoveredArticles: Article[];
    newOrUpdatedBodies: Array<{ id: string; content: string }>;
    deletedArticleIds: string[];
    newReadStates: ReadStateEntry[];
}

/**
 * Reconcile newly fetched feed articles against existing articles, the permanent
 * `readState` ledger, and per-feed `markedReadAt` watermarks so read items never
 * resurrect as unread across restarts or feed refreshes.
 */
export function reconcileFetchedArticles(input: ReconcileInput): ReconcileResult {
    const {
        fetchedArticles,
        existingArticles,
        readStateMap,
        feedsById,
        retentionDays,
        now = Date.now(),
    } = input;

    // Index existing articles by canonical keys, preferring already read/saved copies
    const existingByKey = new Map<string, Article>();
    for (const existing of existingArticles) {
        for (const key of getArticleIdentityKeys(existing)) {
            const prev = existingByKey.get(key);
            if (!prev || (!prev.isRead && existing.isRead) || (!prev.isSaved && existing.isSaved)) {
                existingByKey.set(key, existing);
            }
        }
    }

    const resolveLedgerAndWatermark = (
        keys: string[],
        feedId: string,
        pubDate?: Date | string,
        fallbackRead: boolean = false,
        fallbackSaved: boolean = false
    ): { isRead: boolean; isSaved: boolean } => {
        let bestExplicit: ReadStateEntry | undefined;
        let ledgerRead = false;
        let ledgerSaved = false;

        for (const key of keys) {
            const entry = readStateMap.get(key);
            if (!entry) continue;
            if (entry.explicit) {
                if (!bestExplicit || entry.updatedAt >= bestExplicit.updatedAt) {
                    bestExplicit = entry;
                }
            }
            if (entry.isRead) ledgerRead = true;
            if (entry.isSaved) ledgerSaved = true;
        }

        const feed = feedsById.get(feedId);
        const pubMs = getTimeMs(pubDate);
        const watermarkedRead = Boolean(feed?.markedReadAt && pubMs > 0 && pubMs <= feed.markedReadAt);

        const explicitWins = Boolean(
            bestExplicit && (!feed?.markedReadAt || bestExplicit.updatedAt > feed.markedReadAt)
        );
        const isRead = explicitWins
            ? bestExplicit!.isRead
            : Boolean(fallbackRead || ledgerRead || watermarkedRead);
        const isSaved = Boolean(fallbackSaved || ledgerSaved);

        return { isRead, isSaved };
    };

    const consumedExistingIds = new Set<string>();
    const seenBatchKeys = new Set<string>();
    const mergedFetched: Article[] = [];
    const currentFeedArticleIds = new Set<string>();
    const newlyDiscoveredArticles: Article[] = [];
    const newOrUpdatedBodies: Array<{ id: string; content: string }> = [];

    for (const fetched of fetchedArticles) {
        const fetchedKeys = getArticleIdentityKeys(fetched);

        // Strong deduplication keys within the incoming batch
        const strongKeys = fetchedKeys.filter((k) => !k.startsWith('title:'));
        if (strongKeys.some((k) => seenBatchKeys.has(k))) {
            continue;
        }
        for (const k of strongKeys) {
            seenBatchKeys.add(k);
        }

        // Locate existing match (prioritizing exact ID -> GUID -> canonical link -> normalized title)
        let existing: Article | undefined;
        for (const key of fetchedKeys) {
            const candidate = existingByKey.get(key);
            if (candidate) {
                existing = candidate;
                break;
            }
        }

        const resolvedId = existing ? existing.id : fetched.id;
        if (existing) {
            consumedExistingIds.add(existing.id);
        }
        currentFeedArticleIds.add(resolvedId);

        const allKeys = existing
            ? Array.from(new Set([...fetchedKeys, ...getArticleIdentityKeys(existing)]))
            : fetchedKeys;

        const { isRead, isSaved } = resolveLedgerAndWatermark(
            allKeys,
            fetched.feedId,
            fetched.pubDate || existing?.pubDate,
            Boolean(existing?.isRead || fetched.isRead),
            Boolean(existing?.isSaved || fetched.isSaved)
        );

        const cleanTitle = fetched.cleanTitle || existing?.cleanTitle || cleanTextFast(fetched.title);
        const cleanSnippet =
            fetched.cleanSnippet ||
            existing?.cleanSnippet ||
            (fetched.contentSnippet ? cleanTextFast(fetched.contentSnippet).slice(0, 200) : undefined);

        const mergedMeta: Article = toArticleMetadata({
            ...existing,
            ...fetched,
            id: resolvedId,
            cleanTitle,
            cleanSnippet,
            image: fetched.image || existing?.image || extractFirstImageUrl(fetched.content),
            isRead,
            isSaved,
        });

        mergedFetched.push(mergedMeta);

        if (fetched.content && fetched.content.trim().length > 0) {
            newOrUpdatedBodies.push({ id: resolvedId, content: fetched.content });
        }

        if (!existing && !isRead) {
            newlyDiscoveredArticles.push(mergedMeta);
        }
    }

    // Preserve unconsumed existing articles (older articles that fell off feeds, or feeds skipped/failed)
    const combined: Article[] = [...mergedFetched];
    const seenFinalIds = new Set(mergedFetched.map((a) => a.id));

    for (const existing of existingArticles) {
        if (consumedExistingIds.has(existing.id) || seenFinalIds.has(existing.id)) {
            continue;
        }
        seenFinalIds.add(existing.id);

        const keys = getArticleIdentityKeys(existing);
        const { isRead, isSaved } = resolveLedgerAndWatermark(
            keys,
            existing.feedId,
            existing.pubDate,
            Boolean(existing.isRead),
            Boolean(existing.isSaved)
        );

        combined.push(
            toArticleMetadata({
                ...existing,
                isRead,
                isSaved,
            })
        );
    }

    // Apply retention policy, recording expired read items in `readState` before deletion
    let finalArticles = combined;
    const deletedArticleIds: string[] = [];
    const newReadStates: ReadStateEntry[] = [];

    if (retentionDays && retentionDays > 0) {
        const cutoffMs = now - retentionDays * 86400 * 1000;
        finalArticles = [];

        for (const article of combined) {
            if (article.isSaved || !article.isRead || currentFeedArticleIds.has(article.id)) {
                finalArticles.push(article);
                continue;
            }
            const pubMs = getTimeMs(article.pubDate) || now;
            if (pubMs >= cutoffMs) {
                finalArticles.push(article);
            } else {
                deletedArticleIds.push(article.id);
                for (const key of getArticleIdentityKeys(article)) {
                    newReadStates.push({
                        key,
                        feedId: article.feedId,
                        isRead: true,
                        updatedAt: now,
                    });
                }
            }
        }
    }

    finalArticles.sort((a, b) => getTimeMs(b.pubDate) - getTimeMs(a.pubDate));

    return {
        finalArticles,
        newlyDiscoveredArticles,
        newOrUpdatedBodies,
        deletedArticleIds,
        newReadStates,
    };
}

/**
 * Execute async work over a list with bounded concurrency and optional AbortSignal.
 */
export async function runWithConcurrency<T, R>(
    items: T[],
    limit: number,
    signal: AbortSignal | undefined,
    worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const workerCount = Math.max(1, Math.min(limit, items.length));

    const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
            if (signal?.aborted) return;
            const currentIndex = nextIndex++;
            if (currentIndex >= items.length) return;
            results[currentIndex] = await worker(items[currentIndex], currentIndex);
        }
    });

    await Promise.all(workers);
    return results;
}
