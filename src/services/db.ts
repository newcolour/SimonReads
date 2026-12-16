import type { Article, Feed, AppSettings } from '../types';
import type { ReadStateEntry } from '../utils/articleIdentity';

const DB_NAME = 'SimonReadsDB';
const DB_VERSION = 1;

const STORES = {
    ARTICLES: 'articles',
    ARTICLE_BODIES: 'articleBodies',
    FEEDS: 'feeds',
    READ_STATE: 'readState',
    SETTINGS: 'settings',
    META: 'meta',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
    });
}

function txDone(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
}

export function openDB(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('IndexedDB is not available in this environment'));
            return;
        }

        const req = indexedDB.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = () => {
            const db = req.result;

            if (!db.objectStoreNames.contains(STORES.ARTICLES)) {
                const articleStore = db.createObjectStore(STORES.ARTICLES, { keyPath: 'id' });
                articleStore.createIndex('feedId', 'feedId', { unique: false });
                articleStore.createIndex('pubDateMs', 'pubDateMs', { unique: false });
                articleStore.createIndex('isRead', 'isRead', { unique: false });
                articleStore.createIndex('isSaved', 'isSaved', { unique: false });
            }

            if (!db.objectStoreNames.contains(STORES.ARTICLE_BODIES)) {
                db.createObjectStore(STORES.ARTICLE_BODIES, { keyPath: 'id' });
            }

            if (!db.objectStoreNames.contains(STORES.FEEDS)) {
                db.createObjectStore(STORES.FEEDS, { keyPath: 'id' });
            }

            if (!db.objectStoreNames.contains(STORES.READ_STATE)) {
                const rsStore = db.createObjectStore(STORES.READ_STATE, { keyPath: 'key' });
                rsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
            }

            if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
                db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
            }

            if (!db.objectStoreNames.contains(STORES.META)) {
                db.createObjectStore(STORES.META, { keyPath: 'key' });
            }
        };

        req.onsuccess = () => {
            const db = req.result;
            db.onversionchange = () => {
                db.close();
                dbPromise = null;
            };
            resolve(db);
        };

        req.onerror = () => {
            dbPromise = null;
            reject(req.error || new Error('Failed to open SimonReadsDB'));
        };
    });

    return dbPromise;
}

function serializeArticleRecord(article: Article) {
    const { content: _content, ...meta } = article;
    const pubDateMs = meta.pubDate
        ? meta.pubDate instanceof Date
            ? meta.pubDate.getTime()
            : new Date(meta.pubDate).getTime()
        : 0;
    return {
        ...meta,
        pubDate: meta.pubDate ? new Date(meta.pubDate).toISOString() : undefined,
        pubDateMs: Number.isFinite(pubDateMs) ? pubDateMs : 0,
        isRead: Boolean(meta.isRead),
        isSaved: Boolean(meta.isSaved),
    };
}

function hydrateArticleRecord(raw: any): Article {
    const { pubDateMs: _ms, ...rest } = raw;
    return {
        ...rest,
        pubDate: raw.pubDate ? new Date(raw.pubDate) : undefined,
        isRead: Boolean(raw.isRead),
        isSaved: Boolean(raw.isSaved),
    };
}

function serializeFeedRecord(feed: Feed) {
    return {
        ...feed,
        lastFetched: feed.lastFetched ? new Date(feed.lastFetched).toISOString() : undefined,
    };
}

function hydrateFeedRecord(raw: any): Feed {
    return {
        ...raw,
        lastFetched: raw.lastFetched ? new Date(raw.lastFetched) : undefined,
    };
}

export async function getMeta<T = any>(key: string): Promise<T | null> {
    const db = await openDB();
    const tx = db.transaction(STORES.META, 'readonly');
    const rec = await requestToPromise<any>(tx.objectStore(STORES.META).get(key));
    return rec ? rec.value : null;
}

export async function putMeta(key: string, value: any): Promise<void> {
    const db = await openDB();
    const tx = db.transaction(STORES.META, 'readwrite');
    tx.objectStore(STORES.META).put({ key, value });
    await txDone(tx);
}

export async function getSettingsRecord(): Promise<AppSettings | null> {
    const db = await openDB();
    const tx = db.transaction(STORES.SETTINGS, 'readonly');
    const rec = await requestToPromise<any>(tx.objectStore(STORES.SETTINGS).get('appSettings'));
    return rec ? rec.value : null;
}

export async function putSettingsRecord(settings: AppSettings): Promise<void> {
    const db = await openDB();
    const tx = db.transaction(STORES.SETTINGS, 'readwrite');
    tx.objectStore(STORES.SETTINGS).put({ key: 'appSettings', value: settings });
    await txDone(tx);
}

export async function getAllFeeds(): Promise<Feed[]> {
    const db = await openDB();
    const tx = db.transaction(STORES.FEEDS, 'readonly');
    const rows = await requestToPromise<any[]>(tx.objectStore(STORES.FEEDS).getAll());
    return rows.map(hydrateFeedRecord);
}

export async function putFeeds(feeds: Feed[], replaceAll = false): Promise<void> {
    const db = await openDB();
    const tx = db.transaction(STORES.FEEDS, 'readwrite');
    const store = tx.objectStore(STORES.FEEDS);
    if (replaceAll) {
        store.clear();
    }
    for (const feed of feeds) {
        store.put(serializeFeedRecord(feed));
    }
    await txDone(tx);
}

export async function getAllArticles(): Promise<Article[]> {
    const db = await openDB();
    const tx = db.transaction(STORES.ARTICLES, 'readonly');
    const rows = await requestToPromise<any[]>(tx.objectStore(STORES.ARTICLES).getAll());
    return rows.map(hydrateArticleRecord);
}

export async function getArticleBody(id: string): Promise<string | undefined> {
    if (!id) return undefined;
    const db = await openDB();
    const tx = db.transaction(STORES.ARTICLE_BODIES, 'readonly');
    const rec = await requestToPromise<any>(tx.objectStore(STORES.ARTICLE_BODIES).get(id));
    return rec?.content;
}

export async function getArticleBodies(ids: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (!ids || ids.length === 0) return result;
    const db = await openDB();
    const tx = db.transaction(STORES.ARTICLE_BODIES, 'readonly');
    const store = tx.objectStore(STORES.ARTICLE_BODIES);
    await Promise.all(
        ids.map(async (id) => {
            const rec = await requestToPromise<any>(store.get(id));
            if (rec?.content !== undefined) {
                result.set(id, rec.content);
            }
        })
    );
    return result;
}

export async function putArticleBody(id: string, content: string): Promise<void> {
    if (!id || !content) return;
    const db = await openDB();
    const tx = db.transaction(STORES.ARTICLE_BODIES, 'readwrite');
    tx.objectStore(STORES.ARTICLE_BODIES).put({ id, content });
    await txDone(tx);
}

export async function getAllReadState(): Promise<Map<string, ReadStateEntry>> {
    const db = await openDB();
    const tx = db.transaction(STORES.READ_STATE, 'readonly');
    const rows = await requestToPromise<ReadStateEntry[]>(tx.objectStore(STORES.READ_STATE).getAll());
    const map = new Map<string, ReadStateEntry>();
    for (const row of rows) {
        map.set(row.key, row);
    }
    return map;
}

export async function markArticleReadTx(
    article: Article,
    readStateEntries: ReadStateEntry[]
): Promise<void> {
    const db = await openDB();
    const tx = db.transaction([STORES.ARTICLES, STORES.READ_STATE], 'readwrite');
    tx.objectStore(STORES.ARTICLES).put(serializeArticleRecord(article));
    const rsStore = tx.objectStore(STORES.READ_STATE);
    for (const entry of readStateEntries) {
        rsStore.put(entry);
    }
    await txDone(tx);
}

export async function markManyArticlesReadTx(
    articles: Article[],
    updatedFeeds: Feed[],
    readStateEntries: ReadStateEntry[]
): Promise<void> {
    const db = await openDB();
    const tx = db.transaction([STORES.ARTICLES, STORES.FEEDS, STORES.READ_STATE], 'readwrite');
    const artStore = tx.objectStore(STORES.ARTICLES);
    for (const article of articles) {
        artStore.put(serializeArticleRecord(article));
    }
    const feedStore = tx.objectStore(STORES.FEEDS);
    for (const feed of updatedFeeds) {
        feedStore.put(serializeFeedRecord(feed));
    }
    const rsStore = tx.objectStore(STORES.READ_STATE);
    for (const entry of readStateEntries) {
        rsStore.put(entry);
    }
    await txDone(tx);
}

export async function deleteArticleTx(
    articleId: string,
    readStateEntries: ReadStateEntry[]
): Promise<void> {
    const db = await openDB();
    const tx = db.transaction([STORES.ARTICLES, STORES.ARTICLE_BODIES, STORES.READ_STATE], 'readwrite');
    tx.objectStore(STORES.ARTICLES).delete(articleId);
    tx.objectStore(STORES.ARTICLE_BODIES).delete(articleId);
    const rsStore = tx.objectStore(STORES.READ_STATE);
    for (const entry of readStateEntries) {
        rsStore.put(entry);
    }
    await txDone(tx);
}

export async function removeFeedAndArticlesTx(
    feedId: string,
    remainingArticles: Article[],
    deleteIds: string[],
    updatedFeeds: Feed[]
): Promise<void> {
    const db = await openDB();
    const tx = db.transaction([STORES.ARTICLES, STORES.ARTICLE_BODIES, STORES.FEEDS], 'readwrite');
    const artStore = tx.objectStore(STORES.ARTICLES);
    const bodyStore = tx.objectStore(STORES.ARTICLE_BODIES);
    for (const id of deleteIds) {
        artStore.delete(id);
        bodyStore.delete(id);
    }
    // Keep any saved articles preserved cleanly
    for (const art of remainingArticles) {
        if (art.feedId === feedId && art.isSaved) {
            artStore.put(serializeArticleRecord(art));
        }
    }
    const feedStore = tx.objectStore(STORES.FEEDS);
    feedStore.delete(feedId);
    for (const feed of updatedFeeds) {
        feedStore.put(serializeFeedRecord(feed));
    }
    await txDone(tx);
}

export async function commitRefreshTx(params: {
    upsertedArticles: Article[];
    newBodies: Array<{ id: string; content: string }>;
    updatedFeeds: Feed[];
    deletedIds: string[];
    newReadStates: ReadStateEntry[];
}): Promise<void> {
    const { upsertedArticles, newBodies, updatedFeeds, deletedIds, newReadStates } = params;
    const db = await openDB();
    const tx = db.transaction(
        [STORES.ARTICLES, STORES.ARTICLE_BODIES, STORES.FEEDS, STORES.READ_STATE],
        'readwrite'
    );

    const artStore = tx.objectStore(STORES.ARTICLES);
    for (const article of upsertedArticles) {
        artStore.put(serializeArticleRecord(article));
    }
    for (const id of deletedIds) {
        artStore.delete(id);
    }

    const bodyStore = tx.objectStore(STORES.ARTICLE_BODIES);
    for (const { id, content } of newBodies) {
        bodyStore.put({ id, content });
    }
    for (const id of deletedIds) {
        bodyStore.delete(id);
    }

    const feedStore = tx.objectStore(STORES.FEEDS);
    for (const feed of updatedFeeds) {
        feedStore.put(serializeFeedRecord(feed));
    }

    const rsStore = tx.objectStore(STORES.READ_STATE);
    for (const entry of newReadStates) {
        rsStore.put(entry);
    }

    await txDone(tx);
}

/**
 * Bulk populate stores in batches during initial non-destructive v4 -> v5 migration.
 */
export async function bulkMigrateToDB(params: {
    feeds: Feed[];
    articlesMeta: Article[];
    bodies: Array<{ id: string; content: string }>;
    readStates: ReadStateEntry[];
    settings: AppSettings | null;
    sectionOrder?: string[];
}): Promise<void> {
    const { feeds, articlesMeta, bodies, readStates, settings, sectionOrder } = params;
    const db = await openDB();

    // Small stores in first transaction
    {
        const tx = db.transaction([STORES.FEEDS, STORES.SETTINGS, STORES.META], 'readwrite');
        const feedStore = tx.objectStore(STORES.FEEDS);
        for (const f of feeds) {
            feedStore.put(serializeFeedRecord(f));
        }
        if (settings) {
            tx.objectStore(STORES.SETTINGS).put({ key: 'appSettings', value: settings });
        }
        if (Array.isArray(sectionOrder) && sectionOrder.length > 0) {
            tx.objectStore(STORES.META).put({ key: 'sectionOrder', value: sectionOrder });
        }
        await txDone(tx);
    }

    // Batch article metadata (1000 per tx)
    const META_BATCH = 1000;
    for (let i = 0; i < articlesMeta.length; i += META_BATCH) {
        const tx = db.transaction(STORES.ARTICLES, 'readwrite');
        const store = tx.objectStore(STORES.ARTICLES);
        const slice = articlesMeta.slice(i, i + META_BATCH);
        for (const art of slice) {
            store.put(serializeArticleRecord(art));
        }
        await txDone(tx);
    }

    // Batch article bodies (250 per tx to avoid large memory spikes)
    const BODY_BATCH = 250;
    for (let i = 0; i < bodies.length; i += BODY_BATCH) {
        const tx = db.transaction(STORES.ARTICLE_BODIES, 'readwrite');
        const store = tx.objectStore(STORES.ARTICLE_BODIES);
        const slice = bodies.slice(i, i + BODY_BATCH);
        for (const body of slice) {
            store.put(body);
        }
        await txDone(tx);
    }

    // Batch readState entries (2000 per tx)
    const RS_BATCH = 2000;
    for (let i = 0; i < readStates.length; i += RS_BATCH) {
        const tx = db.transaction(STORES.READ_STATE, 'readwrite');
        const store = tx.objectStore(STORES.READ_STATE);
        const slice = readStates.slice(i, i + RS_BATCH);
        for (const entry of slice) {
            store.put(entry);
        }
        await txDone(tx);
    }

    // Mark migration complete LAST so interrupted migrations automatically retry cleanly
    await putMeta('v5Migration', { migratedAt: Date.now(), articlesCount: articlesMeta.length, feedsCount: feeds.length });
}

export async function clearAllTx(): Promise<void> {
    const db = await openDB();
    const tx = db.transaction(
        [STORES.ARTICLES, STORES.ARTICLE_BODIES, STORES.FEEDS, STORES.READ_STATE],
        'readwrite'
    );
    tx.objectStore(STORES.ARTICLES).clear();
    tx.objectStore(STORES.ARTICLE_BODIES).clear();
    tx.objectStore(STORES.FEEDS).clear();
    tx.objectStore(STORES.READ_STATE).clear();
    await txDone(tx);
}

/**
 * Bound readState growth without evicting explicit overrides or recent read history.
 */
export async function pruneOldReadState(maxAgeDays = 180): Promise<void> {
    const db = await openDB();
    const cutoff = Date.now() - maxAgeDays * 86400 * 1000;
    const tx = db.transaction(STORES.READ_STATE, 'readwrite');
    const store = tx.objectStore(STORES.READ_STATE);
    const index = store.index('updatedAt');
    const req = index.openCursor(IDBKeyRange.upperBound(cutoff));
    await new Promise<void>((resolve, reject) => {
        req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) {
                resolve();
                return;
            }
            const entry = cursor.value as ReadStateEntry;
            if (!entry.isSaved && !entry.explicit) {
                cursor.delete();
            }
            cursor.continue();
        };
        req.onerror = () => reject(req.error);
    });
    await txDone(tx);
}
