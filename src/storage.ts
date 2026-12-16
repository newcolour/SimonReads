import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Feed, Article, AppSettings } from './types';
import {
    getArticleIdentityKeys,
    toArticleMetadata,
    ReadStateEntry,
} from './utils/articleIdentity';
import { cleanTextFast, extractFirstImageUrl } from './utils/textUtils';
import {
    getMeta,
    getSettingsRecord,
    putSettingsRecord,
    putMeta,
    getAllFeeds,
    putFeeds,
    getAllArticles,
    getArticleBody,
    getArticleBodies,
    putArticleBody,
    getAllReadState,
    markArticleReadTx,
    markManyArticlesReadTx,
    deleteArticleTx,
    removeFeedAndArticlesTx,
    commitRefreshTx,
    bulkMigrateToDB,
    clearAllTx,
    pruneOldReadState,
} from './services/db';

const FEEDS_KEY = 'rss-reader-feeds';
const ARTICLES_KEY = 'rss-reader-articles';
const SETTINGS_KEY = 'rss-reader-settings';
const SECTION_ORDER_KEY = 'rss-reader-section-order';

function getIpcRenderer() {
    if (Capacitor.isNativePlatform()) return null;
    return (window as any).ipcRenderer || null;
}

export function getDefaultSettings(): AppSettings {
    return {
        autoRefreshInterval: 0,
        retentionPeriod: 30,
        theme: 'dark',
        font: 'system-ui',
        fontSize: 'medium',
        geminiApiKey: '',
        geminiModel: 'gemini-2.5-flash',
        openaiApiKey: '',
        summaryTone: 'neutral',
        summaryLanguage: 'English',
        summaryLength: 'medium',
        summaryDepth: 'detailed',
        summaryPrompt: '',
        readAloudLanguage: 'en',
        podcastStyle: 'summary',
        podcastLength: 'medium',
        podcastTone: 'neutral',
        podcastLanguage: 'English',
        podcastCustomPrompt: '',
        ttsProvider: 'free',
        edgeVoiceGender: 'auto',
        edgeVoice: 'auto',
        edgePitch: '+0Hz',
        edgeRate: 1.0,
        aiProvider: 'gemini',
        dailyNewsreelTimeHorizon: 24,
        usePublicationColors: true,
        emailEnabled: false,
        emailSmtpHost: '',
        emailSmtpPort: 587,
        emailSmtpSecure: false,
        emailSmtpUser: '',
        emailSmtpPassword: '',
        emailFrom: '',
        emailTo: '',
        emailSendTime: '08:00',
        emailTimeHorizon: 12,
        readingPersonality: 'conversational-curator',
        autoSwitchEnabled: false,
        autoSwitchTrigger: 'manual',
        personalitySchedule: {
            enabled: false,
            morning: 'daily-brief',
            afternoon: 'conversational-curator',
            evening: 'deep-diver',
            night: 'focused-minimalist',
        },
    };
}

function normalizeSettings(rawSettings?: Partial<AppSettings> | null): { settings: AppSettings; migratedModel: boolean } {
    const merged: AppSettings = {
        ...getDefaultSettings(),
        ...(rawSettings || {}),
    };
    const obsoleteModels = [
        'gemini-1.5-flash',
        'gemini-1.5-flash-latest',
        'gemini-1.5-pro',
        'gemini-1.5-flash-8b',
        'gemma-3-12b-it',
        'gemini-flash-latest',
    ];
    let migratedModel = false;
    if (merged.geminiModel && obsoleteModels.includes(merged.geminiModel)) {
        merged.geminiModel = 'gemini-2.5-flash';
        migratedModel = true;
    }
    if (merged.newsreelGeminiModel && obsoleteModels.includes(merged.newsreelGeminiModel)) {
        merged.newsreelGeminiModel = 'gemini-2.5-flash';
        migratedModel = true;
    }
    return { settings: merged, migratedModel };
}

function deduplicateLegacyArticles(rawArticles: any[]): {
    articlesMeta: Article[];
    bodies: Array<{ id: string; content: string }>;
    readStates: ReadStateEntry[];
} {
    const keyToIndex = new Map<string, number>();
    const mergedList: Article[] = [];
    const bodiesMap = new Map<string, string>();
    const now = Date.now();

    for (const raw of rawArticles) {
        if (!raw || !raw.id) continue;
        const article: Article = {
            ...raw,
            pubDate: raw.pubDate ? new Date(raw.pubDate) : undefined,
            isRead: Boolean(raw.isRead),
            isSaved: Boolean(raw.isSaved),
        };
        const keys = getArticleIdentityKeys(article);

        let matchIdx: number | undefined;
        for (const k of keys) {
            const idx = keyToIndex.get(k);
            if (idx !== undefined) {
                matchIdx = idx;
                break;
            }
        }

        const extractedImage = article.image || extractFirstImageUrl(article.content);
        const cleanTitle = article.cleanTitle || cleanTextFast(article.title);
        const cleanSnippet =
            article.cleanSnippet ||
            (article.contentSnippet ? cleanTextFast(article.contentSnippet).slice(0, 200) : undefined);

        if (matchIdx !== undefined) {
            const prev = mergedList[matchIdx];
            mergedList[matchIdx] = {
                ...prev,
                isRead: prev.isRead || article.isRead,
                isSaved: prev.isSaved || article.isSaved,
                image: prev.image || extractedImage,
                cleanTitle: prev.cleanTitle || cleanTitle,
                cleanSnippet: prev.cleanSnippet || cleanSnippet,
            };
            if (!bodiesMap.has(prev.id) && article.content) {
                bodiesMap.set(prev.id, article.content);
            }
            for (const k of keys) {
                if (!keyToIndex.has(k)) keyToIndex.set(k, matchIdx);
            }
        } else {
            const idx = mergedList.length;
            const meta = toArticleMetadata({
                ...article,
                image: extractedImage,
                cleanTitle,
                cleanSnippet,
            });
            mergedList.push(meta);
            if (article.content) {
                bodiesMap.set(article.id, article.content);
            }
            for (const k of keys) {
                if (!keyToIndex.has(k)) keyToIndex.set(k, idx);
            }
        }
    }

    const readStates: ReadStateEntry[] = [];
    for (const art of mergedList) {
        if (art.isRead || art.isSaved) {
            const ts = art.pubDate ? new Date(art.pubDate).getTime() || now : now;
            for (const key of getArticleIdentityKeys(art)) {
                readStates.push({
                    key,
                    feedId: art.feedId,
                    isRead: art.isRead,
                    isSaved: Boolean(art.isSaved),
                    updatedAt: ts,
                });
            }
        }
    }

    const bodies = Array.from(bodiesMap.entries()).map(([id, content]) => ({ id, content }));
    return { articlesMeta: mergedList, bodies, readStates };
}

/**
 * Read legacy v4 storage read-only so existing v4.5.18 installation and data.json remain intact.
 */
async function readLegacySnapshot(): Promise<{
    feeds: Feed[];
    articles: any[];
    settings: Partial<AppSettings> | null;
    sectionOrder: string[];
}> {
    const ipc = getIpcRenderer();
    if (ipc) {
        try {
            const data = await ipc.invoke('read-data');
            const feeds: Feed[] = (data?.[FEEDS_KEY] || []).map((f: any) => ({
                ...f,
                lastFetched: f.lastFetched ? new Date(f.lastFetched) : undefined,
            }));
            const articles: any[] = Array.isArray(data?.[ARTICLES_KEY]) ? data[ARTICLES_KEY] : [];
            const settings = data?.[SETTINGS_KEY] || null;
            const sectionOrder = Array.isArray(data?.[SECTION_ORDER_KEY]) ? data[SECTION_ORDER_KEY] : [];
            return { feeds, articles, settings, sectionOrder };
        } catch (err) {
            console.warn('[Storage] Failed reading legacy Electron data.json:', err);
        }
    }

    if (Capacitor.isNativePlatform()) {
        let articles: any[] = [];
        try {
            const res = await Filesystem.readFile({
                path: 'articles.json',
                directory: Directory.Data,
                encoding: Encoding.UTF8,
            });
            articles = JSON.parse(res.data as string);
        } catch {
            articles = [];
        }
        const rawFeeds = localStorage.getItem(FEEDS_KEY);
        const rawSettings = localStorage.getItem(SETTINGS_KEY);
        const rawOrder = localStorage.getItem(SECTION_ORDER_KEY);
        const feeds = rawFeeds
            ? JSON.parse(rawFeeds).map((f: any) => ({
                  ...f,
                  lastFetched: f.lastFetched ? new Date(f.lastFetched) : undefined,
              }))
            : [];
        return {
            feeds,
            articles,
            settings: rawSettings ? JSON.parse(rawSettings) : null,
            sectionOrder: rawOrder ? JSON.parse(rawOrder) : [],
        };
    }

    // Plain web fallback
    const parseLs = (k: string) => {
        try {
            const v = localStorage.getItem(k);
            return v ? JSON.parse(v) : null;
        } catch {
            return null;
        }
    };
    const feedsRaw = parseLs(FEEDS_KEY) || [];
    return {
        feeds: feedsRaw.map((f: any) => ({
            ...f,
            lastFetched: f.lastFetched ? new Date(f.lastFetched) : undefined,
        })),
        articles: parseLs(ARTICLES_KEY) || [],
        settings: parseLs(SETTINGS_KEY),
        sectionOrder: parseLs(SECTION_ORDER_KEY) || [],
    };
}

let cachedSectionOrder: string[] | null = null;

function buildReadStateEntries(
    article: Article,
    overrides: { isRead: boolean; isSaved?: boolean; explicit?: boolean },
    updatedAt: number
): ReadStateEntry[] {
    return getArticleIdentityKeys(article).map((key) => ({
        key,
        feedId: article.feedId,
        isRead: overrides.isRead,
        isSaved: overrides.isSaved ?? article.isSaved,
        explicit: overrides.explicit,
        updatedAt,
    }));
}

export const storage = {
    async loadAllDataAsync(): Promise<{
        feeds: Feed[];
        articles: Article[];
        settings: AppSettings;
        readStateMap: Map<string, ReadStateEntry>;
        sectionOrder: string[];
    }> {
        try {
            const migrated = await getMeta('v5Migration');
            if (!migrated) {
                console.log('[Storage] Running one-time non-destructive v4 -> v5 IndexedDB migration...');
                const legacy = await readLegacySnapshot();
                const { settings } = normalizeSettings(legacy.settings);
                const { articlesMeta, bodies, readStates } = deduplicateLegacyArticles(legacy.articles);

                await bulkMigrateToDB({
                    feeds: legacy.feeds,
                    articlesMeta,
                    bodies,
                    readStates,
                    settings,
                    sectionOrder: legacy.sectionOrder,
                });

                // Keep Electron's lightweight split config files warm in background
                const ipc = getIpcRenderer();
                if (ipc) {
                    ipc.invoke('write-config', { key: 'settings', value: settings }).catch(() => {});
                    ipc.invoke('write-config', { key: 'feeds', value: legacy.feeds }).catch(() => {});
                }
                console.log(
                    `[Storage] Migration complete: ${legacy.feeds.length} feeds, ${articlesMeta.length} articles, ${bodies.length} bodies`
                );
            }

            const [feeds, articles, storedSettings, readStateMap, storedOrder] = await Promise.all([
                getAllFeeds(),
                getAllArticles(),
                getSettingsRecord(),
                getAllReadState(),
                getMeta<string[]>('sectionOrder'),
            ]);

            const { settings, migratedModel } = normalizeSettings(storedSettings);
            if (migratedModel) {
                putSettingsRecord(settings).catch(() => {});
            }

            const sectionOrder = Array.isArray(storedOrder) ? storedOrder : [];
            cachedSectionOrder = sectionOrder;

            // Opportunistically prune stale (>180d) non-explicit read-state keys in background
            pruneOldReadState(180).catch((e) => console.warn('[Storage] readState prune warning:', e));

            return {
                feeds,
                articles,
                settings,
                readStateMap,
                sectionOrder,
            };
        } catch (err) {
            console.error('[Storage] IndexedDB load failed, falling back to legacy snapshot:', err);
            const legacy = await readLegacySnapshot();
            const { settings } = normalizeSettings(legacy.settings);
            const readStateMap = new Map<string, ReadStateEntry>();
            const articles = (legacy.articles || []).map((raw: any) => ({
                ...raw,
                pubDate: raw.pubDate ? new Date(raw.pubDate) : undefined,
                isRead: Boolean(raw.isRead),
                isSaved: Boolean(raw.isSaved),
            }));
            return {
                feeds: legacy.feeds,
                articles,
                settings,
                readStateMap,
                sectionOrder: legacy.sectionOrder,
            };
        }
    },

    async getArticleContent(id: string): Promise<string | undefined> {
        try {
            return await getArticleBody(id);
        } catch (e) {
            console.warn('[Storage] Failed reading article body:', e);
            return undefined;
        }
    },

    async getArticleContents(ids: string[]): Promise<Map<string, string>> {
        try {
            return await getArticleBodies(ids);
        } catch (e) {
            console.warn('[Storage] Failed reading batch article bodies:', e);
            return new Map();
        }
    },

    async saveArticleContent(id: string, content: string): Promise<void> {
        try {
            await putArticleBody(id, content);
        } catch (e) {
            console.warn('[Storage] Failed saving article body:', e);
        }
    },

    async markArticleRead(article: Article, isRead: boolean, explicit = false): Promise<ReadStateEntry[]> {
        const updatedMeta = toArticleMetadata({ ...article, isRead });
        const entries = buildReadStateEntries(updatedMeta, { isRead, explicit }, Date.now());
        try {
            await markArticleReadTx(updatedMeta, entries);
        } catch (e) {
            console.error('[Storage] Failed persisting markArticleRead:', e);
        }
        return entries;
    },

    async toggleArticleSaved(article: Article, isSaved: boolean): Promise<ReadStateEntry[]> {
        const updatedMeta = toArticleMetadata({ ...article, isSaved });
        const entries = buildReadStateEntries(
            updatedMeta,
            { isRead: Boolean(updatedMeta.isRead), isSaved },
            Date.now()
        );
        try {
            await markArticleReadTx(updatedMeta, entries);
        } catch (e) {
            console.error('[Storage] Failed persisting toggleArticleSaved:', e);
        }
        return entries;
    },

    async markFeedRead(updatedArticles: Article[], updatedFeed: Feed): Promise<ReadStateEntry[]> {
        const now = Date.now();
        const entries: ReadStateEntry[] = [];
        const feedArticles = updatedArticles.filter((art) => art.feedId === updatedFeed.id);
        const metas = feedArticles.map((art) => {
            const meta = toArticleMetadata({ ...art, isRead: true });
            entries.push(...buildReadStateEntries(meta, { isRead: true, explicit: false }, now));
            return meta;
        });
        try {
            await markManyArticlesReadTx(metas, [updatedFeed], entries);
            const ipc = getIpcRenderer();
            if (ipc) {
                const feeds = await getAllFeeds();
                ipc.invoke('write-config', { key: 'feeds', value: feeds }).catch(() => {});
            }
        } catch (e) {
            console.error('[Storage] Failed persisting markFeedRead:', e);
        }
        return entries;
    },

    async markAllRead(updatedArticles: Article[], updatedFeeds: Feed[]): Promise<ReadStateEntry[]> {
        const now = Date.now();
        const entries: ReadStateEntry[] = [];
        const metas = updatedArticles.map((art) => {
            const meta = toArticleMetadata({ ...art, isRead: true });
            entries.push(...buildReadStateEntries(meta, { isRead: true, explicit: false }, now));
            return meta;
        });
        try {
            await markManyArticlesReadTx(metas, updatedFeeds, entries);
            const ipc = getIpcRenderer();
            if (ipc) {
                ipc.invoke('write-config', { key: 'feeds', value: updatedFeeds }).catch(() => {});
            }
        } catch (e) {
            console.error('[Storage] Failed persisting markAllRead:', e);
        }
        return entries;
    },

    async deleteArticle(article: Article): Promise<ReadStateEntry[]> {
        // Record in readState so deleted article does not resurrect as unread
        const entries = buildReadStateEntries(article, { isRead: true, explicit: true }, Date.now());
        try {
            await deleteArticleTx(article.id, entries);
        } catch (e) {
            console.error('[Storage] Failed persisting deleteArticle:', e);
        }
        return entries;
    },

    async removeFeed(
        feedId: string,
        remainingArticles: Article[],
        deleteIds: string[],
        updatedFeeds: Feed[]
    ): Promise<void> {
        try {
            await removeFeedAndArticlesTx(feedId, remainingArticles, deleteIds, updatedFeeds);
            const ipc = getIpcRenderer();
            if (ipc) {
                ipc.invoke('write-config', { key: 'feeds', value: updatedFeeds }).catch(() => {});
            }
        } catch (e) {
            console.error('[Storage] Failed persisting removeFeed:', e);
        }
    },

    async commitRefresh(params: {
        upsertedArticles: Article[];
        newBodies: Array<{ id: string; content: string }>;
        updatedFeeds: Feed[];
        deletedIds: string[];
        newReadStates: ReadStateEntry[];
    }): Promise<void> {
        try {
            await commitRefreshTx({
                ...params,
                upsertedArticles: params.upsertedArticles.map(toArticleMetadata),
            });
            const ipc = getIpcRenderer();
            if (ipc) {
                ipc.invoke('write-config', { key: 'feeds', value: params.updatedFeeds }).catch(() => {});
            }
        } catch (e) {
            console.error('[Storage] Failed persisting commitRefresh:', e);
        }
    },

    async getArticlesAsync(): Promise<Article[]> {
        try {
            return await getAllArticles();
        } catch {
            return [];
        }
    },

    saveFeeds(feeds: Feed[]): void {
        putFeeds(feeds, true).catch((e) => console.error('[Storage] Failed saving feeds:', e));
        const ipc = getIpcRenderer();
        if (ipc) {
            ipc.invoke('write-config', { key: 'feeds', value: feeds }).catch(() => {});
        } else if (Capacitor.isNativePlatform()) {
            try {
                localStorage.setItem(FEEDS_KEY, JSON.stringify(feeds));
            } catch {
                // Ignore localStorage quota warnings
            }
        }
    },

    saveSettings(settings: AppSettings): void {
        putSettingsRecord(settings).catch((e) => console.error('[Storage] Failed saving settings:', e));
        const ipc = getIpcRenderer();
        if (ipc) {
            ipc.invoke('write-config', { key: 'settings', value: settings }).catch(() => {});
        }
        try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
        } catch {
            // Ignore localStorage quota warnings
        }
    },

    getSectionOrder(): string[] {
        if (cachedSectionOrder) return cachedSectionOrder;
        try {
            const raw = localStorage.getItem(SECTION_ORDER_KEY);
            return raw ? JSON.parse(raw) : [];
        } catch {
            return [];
        }
    },

    saveSectionOrder(order: string[]): void {
        cachedSectionOrder = order;
        putMeta('sectionOrder', order).catch((e) => console.error('[Storage] Failed saving sectionOrder:', e));
        try {
            localStorage.setItem(SECTION_ORDER_KEY, JSON.stringify(order));
        } catch {
            // Ignore
        }
    },

    async clearAllDataAsync(): Promise<void> {
        try {
            await clearAllTx();
            const ipc = getIpcRenderer();
            if (ipc) {
                ipc.invoke('write-config', { key: 'feeds', value: [] }).catch(() => {});
            }
        } catch (e) {
            console.error('[Storage] Failed clearing data:', e);
        }
    },
};
