import { Article } from '../types';
import { RetrievedArticle, OnlineSource } from './librarySearchService';
import { getMeta, putMeta } from './db';

export type SearchMode = 'follow_up' | 'online_deep_dive' | 'new_topic';

export interface ChatTurn {
    id: string;
    type: 'global_search' | 'deep_dive' | 'online_deep_dive';
    query: string;
    answer: string;
    retrievedArticles: RetrievedArticle[];
    onlineSources?: OnlineSource[];
    excludedSourceIds?: string[];
    excludedOnlineUrls?: string[];
    isDirtySources?: boolean;
    targetTitle?: string;
    provider: string;
    timestamp: string;
}

export interface AskLibraryConversation {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    turns: ChatTurn[];
    activeMode: SearchMode;
    timeRange: 'all' | 'last24h' | 'last7d' | 'last30d';
    scope: 'all' | 'saved' | 'unread';
    selectedCategory: string;
    excludedFeedIds?: string[];
}

const META_CONVERSATIONS_KEY = 'ask-library-conversations-v1';
const META_ACTIVE_ID_KEY = 'ask-library-active-conversation-v1';
const MAX_CONVERSATIONS = 50;

function stripArticleForStorage(article: Article): Article {
    return {
        id: article.id,
        feedId: article.feedId,
        feedTitle: article.feedTitle,
        title: article.title,
        cleanTitle: article.cleanTitle,
        link: article.link,
        pubDate: article.pubDate ? new Date(article.pubDate) : undefined,
        creator: article.creator,
        contentSnippet: article.contentSnippet,
        cleanSnippet: article.cleanSnippet,
        guid: article.guid,
        isoDate: article.isoDate,
        isRead: Boolean(article.isRead),
        isSaved: Boolean(article.isSaved),
        mediaType: article.mediaType,
        enclosure: article.enclosure,
        duration: article.duration,
        image: article.image,
        categories: article.categories,
        isWebSource: article.isWebSource,
    };
}

function serializeConversation(conv: AskLibraryConversation): any {
    return {
        ...conv,
        turns: conv.turns.map(turn => ({
            ...turn,
            retrievedArticles: (turn.retrievedArticles || []).map(item => {
                const stripped = stripArticleForStorage(item.article);
                return {
                    ...item,
                    article: {
                        ...stripped,
                        pubDate: stripped.pubDate ? stripped.pubDate.toISOString() : undefined,
                    },
                };
            }),
        })),
    };
}

function hydrateConversation(raw: any): AskLibraryConversation {
    return {
        id: raw.id,
        title: raw.title || 'Conversazione',
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: raw.updatedAt || raw.createdAt || new Date().toISOString(),
        activeMode: raw.activeMode || 'follow_up',
        timeRange: raw.timeRange || 'all',
        scope: raw.scope || 'all',
        selectedCategory: raw.selectedCategory || 'all',
        excludedFeedIds: Array.isArray(raw.excludedFeedIds) ? raw.excludedFeedIds : [],
        turns: Array.isArray(raw.turns)
            ? raw.turns.map((turn: any) => ({
                ...turn,
                retrievedArticles: Array.isArray(turn.retrievedArticles)
                    ? turn.retrievedArticles.map((item: any) => ({
                        ...item,
                        article: {
                            ...item.article,
                            pubDate: item.article?.pubDate ? new Date(item.article.pubDate) : undefined,
                            isRead: Boolean(item.article?.isRead),
                            isSaved: Boolean(item.article?.isSaved),
                        },
                    }))
                    : [],
                onlineSources: Array.isArray(turn.onlineSources) ? turn.onlineSources : undefined,
                excludedSourceIds: Array.isArray(turn.excludedSourceIds) ? turn.excludedSourceIds : undefined,
                excludedOnlineUrls: Array.isArray(turn.excludedOnlineUrls) ? turn.excludedOnlineUrls : undefined,
            }))
            : [],
    };
}

export function deriveConversationTitle(turns: ChatTurn[]): string {
    const raw = turns[0]?.query?.trim() || 'Nuova conversazione';
    return raw.length > 72 ? raw.slice(0, 72).trimEnd() + '…' : raw;
}

export async function loadAskLibraryHistory(): Promise<{
    conversations: AskLibraryConversation[];
    activeConversationId: string | null;
}> {
    let rawList: any[] | null = null;
    let rawActiveId: string | null = null;

    try {
        rawList = await getMeta<any[]>(META_CONVERSATIONS_KEY);
        rawActiveId = await getMeta<string | null>(META_ACTIVE_ID_KEY);
    } catch (err) {
        console.warn('IndexedDB read for AskLibrary history failed, falling back to localStorage:', err);
    }

    if (!Array.isArray(rawList)) {
        try {
            const lsRaw = localStorage.getItem(META_CONVERSATIONS_KEY);
            if (lsRaw) {
                const parsed = JSON.parse(lsRaw);
                if (Array.isArray(parsed)) rawList = parsed;
            }
        } catch {
            rawList = null;
        }
    }

    if (rawActiveId === null) {
        try {
            rawActiveId = localStorage.getItem(META_ACTIVE_ID_KEY);
        } catch {
            rawActiveId = null;
        }
    }

    const conversations = (Array.isArray(rawList) ? rawList : [])
        .filter(item => item && typeof item.id === 'string')
        .map(hydrateConversation)
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
        .slice(0, MAX_CONVERSATIONS);

    const activeExists = rawActiveId && conversations.some(c => c.id === rawActiveId);
    return {
        conversations,
        activeConversationId: activeExists ? rawActiveId : null,
    };
}

export async function saveAskLibraryConversations(
    conversations: AskLibraryConversation[],
    activeConversationId: string | null
): Promise<void> {
    const capped = [...conversations]
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
        .slice(0, MAX_CONVERSATIONS)
        .map(serializeConversation);

    try {
        await putMeta(META_CONVERSATIONS_KEY, capped);
        await putMeta(META_ACTIVE_ID_KEY, activeConversationId);
    } catch (err) {
        console.warn('IndexedDB write for AskLibrary history failed, falling back to localStorage:', err);
        try {
            localStorage.setItem(META_CONVERSATIONS_KEY, JSON.stringify(capped));
            if (activeConversationId) {
                localStorage.setItem(META_ACTIVE_ID_KEY, activeConversationId);
            } else {
                localStorage.removeItem(META_ACTIVE_ID_KEY);
            }
        } catch (lsErr) {
            console.error('Failed to persist AskLibrary history:', lsErr);
        }
    }
}

export async function saveActiveAskLibraryConversationId(
    activeConversationId: string | null
): Promise<void> {
    try {
        await putMeta(META_ACTIVE_ID_KEY, activeConversationId);
    } catch {
        try {
            if (activeConversationId) {
                localStorage.setItem(META_ACTIVE_ID_KEY, activeConversationId);
            } else {
                localStorage.removeItem(META_ACTIVE_ID_KEY);
            }
        } catch {
            // ignore
        }
    }
}
