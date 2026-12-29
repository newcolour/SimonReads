import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Capacitor } from '@capacitor/core';
import {
    Sparkles, X, Search, Clock, Bookmark, Filter, Copy, Check,
    ExternalLink, RefreshCw, AlertCircle, FileText, Target,
    Globe, CornerDownRight, Layers, Compass,
    Rss, ChevronDown, Plus, SlidersHorizontal,
    History, PanelLeft, Maximize2, Minimize2, MessageSquare,
    Trash2, ArrowLeft, Menu
} from 'lucide-react';
import { Article, Feed, AppSettings } from '../types';
import {
    askLibraryAI,
    deepDiveLibraryAI,
    onlineDeepDiveLibraryAI,
    regenerateLibraryReportAI,
    regenerateOnlineDeepDiveAI,
    RetrievedArticle,
    OnlineSource,
    LibraryQueryOptions
} from '../services/librarySearchService';
import {
    SearchMode,
    ChatTurn,
    AskLibraryConversation,
    loadAskLibraryHistory,
    saveAskLibraryConversations,
    saveActiveAskLibraryConversationId,
    deriveConversationTitle
} from '../services/askLibraryStorage';
import { downloadFile } from '../exportService';
import { openExternalUrl, isElectron } from '../utils/platform';
import ArticleView from './ArticleView';
import './AskLibrary.css';

export type { SearchMode, ChatTurn };

interface AskLibraryProps {
    articles: Article[];
    feeds: Feed[];
    settings: AppSettings;
    onClose: () => void;
    onSelectArticle: (article: Article) => void;
    embedded?: boolean;
    onToggleSaved?: (articleId: string) => void;
    onDeleteArticle?: (articleId: string) => void;
    onOpenMobileMenu?: () => void;
}

type PreviewSource =
    | { kind: 'article'; article: Article }
    | { kind: 'web'; source: OnlineSource };

const SUGGESTIONS = [
    "Quali sono gli sviluppi più importanti nei miei feed?",
    "Riassumi le novità su AI & Tech dell'ultima settimana",
    "Quali sono i punti chiave dei miei articoli salvati?",
    "Sintetizza le notizie economiche e di mercato recenti"
];

const REPORT_LENGTH_LABELS: Record<string, string> = {
    short: 'Breve',
    medium: 'Medio',
    long: 'Lungo'
};

const REPORT_DEPTH_LABELS: Record<string, string> = {
    brief: 'Sintetico',
    detailed: 'Dettagliato',
    comprehensive: 'Completo'
};

type HistoryBucket = 'Oggi' | 'Ieri' | 'Ultimi 7 giorni' | 'Più vecchie';
const BUCKET_ORDER: HistoryBucket[] = ['Oggi', 'Ieri', 'Ultimi 7 giorni', 'Più vecchie'];

function getHistoryBucket(isoDate: string): HistoryBucket {
    const d = new Date(isoDate);
    if (Number.isNaN(d.getTime())) return 'Più vecchie';

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
    const sevenDaysAgo = startOfToday - 7 * 24 * 60 * 60 * 1000;
    const ts = d.getTime();

    if (ts >= startOfToday) return 'Oggi';
    if (ts >= startOfYesterday) return 'Ieri';
    if (ts >= sevenDaysAgo) return 'Ultimi 7 giorni';
    return 'Più vecchie';
}

function formatHistoryTimestamp(isoDate: string): string {
    const d = new Date(isoDate);
    if (Number.isNaN(d.getTime())) return '';
    const bucket = getHistoryBucket(isoDate);
    if (bucket === 'Oggi' || bucket === 'Ieri') {
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString([], { day: '2-digit', month: 'short' });
}

export default function AskLibrary({
    articles,
    feeds,
    settings,
    onClose,
    onSelectArticle,
    embedded = true,
    onToggleSaved,
    onDeleteArticle,
    onOpenMobileMenu
}: AskLibraryProps) {
    const [query, setQuery] = useState('');
    const [timeRange, setTimeRange] = useState<'all' | 'last24h' | 'last7d' | 'last30d'>('all');
    const [scope, setScope] = useState<'all' | 'saved' | 'unread'>('all');
    const [selectedCategory, setSelectedCategory] = useState<string>('all');
    const [excludedFeedIds, setExcludedFeedIds] = useState<Set<string>>(() => new Set());
    const [showFeedFilter, setShowFeedFilter] = useState(false);
    const [feedFilterSearch, setFeedFilterSearch] = useState('');

    // Conversation turns & persistence
    const [conversations, setConversations] = useState<AskLibraryConversation[]>([]);
    const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
    const [showHistory, setShowHistory] = useState<boolean>(() =>
        typeof window !== 'undefined' ? window.innerWidth >= 960 : true
    );
    const [historySearch, setHistorySearch] = useState('');
    const [turns, setTurns] = useState<ChatTurn[]>([]);
    const [activeMode, setActiveMode] = useState<SearchMode>('new_topic');
    const [selectedArticleId, setSelectedArticleId] = useState<string>('all');

    // In-panel source viewer
    const [previewSource, setPreviewSource] = useState<PreviewSource | null>(null);
    const [previewExpanded, setPreviewExpanded] = useState(false);

    const [isLoading, setIsLoading] = useState(false);
    const [regeneratingTurnId, setRegeneratingTurnId] = useState<string | null>(null);
    const [loadingMessage, setLoadingMessage] = useState('Scansione della libreria in corso...');
    const [error, setError] = useState<string | null>(null);
    const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);

    const turnsEndRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const feedFilterRef = useRef<HTMLDivElement | null>(null);
    const historyLoadedRef = useRef(false);
    const conversationsRef = useRef<AskLibraryConversation[]>([]);
    const activeConversationIdRef = useRef<string | null>(null);

    useEffect(() => {
        conversationsRef.current = conversations;
    }, [conversations]);

    useEffect(() => {
        activeConversationIdRef.current = activeConversationId;
    }, [activeConversationId]);

    // Load persisted conversation chronology on mount
    useEffect(() => {
        let cancelled = false;
        loadAskLibraryHistory()
            .then(({ conversations: saved, activeConversationId: savedActiveId }) => {
                if (cancelled) return;
                conversationsRef.current = saved;
                setConversations(saved);
                if (savedActiveId) {
                    const active = saved.find(c => c.id === savedActiveId);
                    if (active) {
                        activeConversationIdRef.current = active.id;
                        setActiveConversationId(active.id);
                        setTurns(active.turns);
                        setActiveMode(active.activeMode || 'follow_up');
                        setTimeRange(active.timeRange || 'all');
                        setScope(active.scope || 'all');
                        setSelectedCategory(active.selectedCategory || 'all');
                        setExcludedFeedIds(new Set(active.excludedFeedIds || []));
                    }
                }
                historyLoadedRef.current = true;
            })
            .catch(() => {
                historyLoadedRef.current = true;
            });
        return () => { cancelled = true; };
    }, []);

    const persistConversationUpdate = useCallback((
        nextTurns: ChatTurn[],
        nextMode: SearchMode,
        convIdOverride?: string | null,
        filterOverrides?: {
            timeRange?: 'all' | 'last24h' | 'last7d' | 'last30d';
            scope?: 'all' | 'saved' | 'unread';
            selectedCategory?: string;
            excludedFeedIds?: string[];
        }
    ) => {
        if (nextTurns.length === 0) return;
        const nowIso = new Date().toISOString();
        const existingId = convIdOverride !== undefined ? convIdOverride : activeConversationIdRef.current;
        const currentList = conversationsRef.current;

        const tRange = filterOverrides?.timeRange ?? timeRange;
        const tScope = filterOverrides?.scope ?? scope;
        const tCategory = filterOverrides?.selectedCategory ?? selectedCategory;
        const tExcluded = filterOverrides?.excludedFeedIds ?? Array.from(excludedFeedIds);

        let targetId = existingId;
        let nextList: AskLibraryConversation[];

        if (existingId && currentList.some(c => c.id === existingId)) {
            nextList = currentList.map(c =>
                c.id === existingId
                    ? {
                        ...c,
                        title: c.title || deriveConversationTitle(nextTurns),
                        updatedAt: nowIso,
                        turns: nextTurns,
                        activeMode: nextMode,
                        timeRange: tRange,
                        scope: tScope,
                        selectedCategory: tCategory,
                        excludedFeedIds: tExcluded
                    }
                    : c
            );
        } else {
            targetId = 'conv-' + Date.now();
            const newConv: AskLibraryConversation = {
                id: targetId,
                title: deriveConversationTitle(nextTurns),
                createdAt: nowIso,
                updatedAt: nowIso,
                turns: nextTurns,
                activeMode: nextMode,
                timeRange: tRange,
                scope: tScope,
                selectedCategory: tCategory,
                excludedFeedIds: tExcluded
            };
            nextList = [newConv, ...currentList];
        }

        nextList.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
        conversationsRef.current = nextList;
        activeConversationIdRef.current = targetId;
        setConversations(nextList);
        setActiveConversationId(targetId);
        saveAskLibraryConversations(nextList, targetId);
    }, [timeRange, scope, selectedCategory, excludedFeedIds]);

    // Extract unique categories from feeds
    const categories = useMemo(
        () => Array.from(new Set(feeds.map(f => f.category || 'Uncategorized'))).filter(Boolean).sort(),
        [feeds]
    );

    // Feeds visible in the pre-search exclusion popover
    const visibleFeedsForFilter = useMemo(() => {
        const q = feedFilterSearch.trim().toLowerCase();
        return feeds
            .filter(f => {
                if (selectedCategory !== 'all' && (f.category || 'Uncategorized') !== selectedCategory) {
                    return false;
                }
                if (q && !f.title.toLowerCase().includes(q) && !f.url.toLowerCase().includes(q)) {
                    return false;
                }
                return true;
            })
            .sort((a, b) => a.title.localeCompare(b.title));
    }, [feeds, selectedCategory, feedFilterSearch]);

    const groupedHistory = useMemo(() => {
        const q = historySearch.trim().toLowerCase();
        const filtered = q
            ? conversations.filter(c =>
                c.title.toLowerCase().includes(q) ||
                c.turns.some(t => t.query.toLowerCase().includes(q))
            )
            : conversations;

        const map = new Map<HistoryBucket, AskLibraryConversation[]>();
        for (const conv of filtered) {
            const bucket = getHistoryBucket(conv.updatedAt);
            const list = map.get(bucket) || [];
            list.push(conv);
            map.set(bucket, list);
        }
        return BUCKET_ORDER
            .map(bucket => ({ bucket, items: map.get(bucket) || [] }))
            .filter(group => group.items.length > 0);
    }, [conversations, historySearch]);

    const toggleFeedExcluded = (feedId: string) => {
        setExcludedFeedIds(prev => {
            const next = new Set(prev);
            if (next.has(feedId)) next.delete(feedId);
            else next.add(feedId);
            return next;
        });
    };

    // Close feed filter popover on click outside
    useEffect(() => {
        if (!showFeedFilter) return;
        const handleClickOutside = (e: MouseEvent) => {
            if (feedFilterRef.current && !feedFilterRef.current.contains(e.target as Node)) {
                setShowFeedFilter(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [showFeedFilter]);

    // Auto-scroll to bottom on new turn or loading
    useEffect(() => {
        turnsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [turns.length, isLoading]);

    // Focus input on mount or mode switch
    useEffect(() => {
        if (!previewSource) {
            inputRef.current?.focus();
        }
    }, [activeMode]);

    // Resolve live article data for preview pane so saved/read toggles stay synced
    const livePreviewArticle = useMemo(() => {
        if (previewSource?.kind !== 'article') return null;
        return articles.find(a => a.id === previewSource.article.id) || previewSource.article;
    }, [previewSource, articles]);

    // Find the most recent turn with at least 1 non-excluded retrieved library article
    const getActiveLibrarySources = (turn: ChatTurn): RetrievedArticle[] => {
        const excluded = new Set(turn.excludedSourceIds || []);
        return (turn.retrievedArticles || []).filter(item => !excluded.has(item.article.id));
    };

    const getActiveOnlineSources = (turn: ChatTurn): OnlineSource[] => {
        const excluded = new Set(turn.excludedOnlineUrls || []);
        return (turn.onlineSources || []).filter(item => !excluded.has(item.url));
    };

    const lastTurnWithArticles = [...turns].reverse().find(t => getActiveLibrarySources(t).length > 0);
    const availableSources = lastTurnWithArticles ? getActiveLibrarySources(lastTurnWithArticles) : [];
    const latestTurn = turns.length > 0 ? turns[turns.length - 1] : null;

    const handleSearch = async (forcedQuery?: string, forcedMode?: SearchMode) => {
        const textToSearch = (forcedQuery !== undefined ? forcedQuery : query).trim();
        if (!textToSearch) return;

        const modeToUse = forcedMode || (turns.length === 0 ? 'new_topic' : activeMode);
        const startConvId = activeConversationIdRef.current;

        setIsLoading(true);
        setError(null);
        setQuery('');

        try {
            if (modeToUse === 'online_deep_dive' && turns.length > 0) {
                setLoadingMessage(
                    selectedArticleId !== 'all'
                        ? 'Ricerca online e analisi approfondita sul Web...'
                        : 'Ricerca fonti web aggiornate e sintesi online in corso...'
                );

                const targetArticlesList = availableSources.map(s => s.article);
                const conversationHistory = turns.flatMap(t => [
                    { role: 'user' as const, text: t.query },
                    { role: 'assistant' as const, text: t.answer }
                ]);
                const initialQuery = turns[0]?.query || '';

                const onlineResult = await onlineDeepDiveLibraryAI(
                    {
                        followUpQuery: textToSearch,
                        targetArticles: targetArticlesList,
                        previousAnswer: latestTurn?.answer,
                        conversationHistory,
                        specificArticleId: selectedArticleId !== 'all' ? selectedArticleId : undefined,
                        initialQuery
                    },
                    settings
                );

                const newTurn: ChatTurn = {
                    id: 'turn-' + Date.now(),
                    type: 'online_deep_dive',
                    query: textToSearch,
                    answer: onlineResult.answer,
                    retrievedArticles: [],
                    onlineSources: onlineResult.onlineSources || [],
                    targetTitle: onlineResult.targetArticleTitle,
                    provider: onlineResult.provider,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                };

                const nextTurns = [...turns, newTurn];
                setTurns(nextTurns);
                setActiveMode('online_deep_dive');
                persistConversationUpdate(nextTurns, 'online_deep_dive', startConvId);
            } else if (modeToUse === 'follow_up' && turns.length > 0 && availableSources.length > 0) {
                setLoadingMessage(
                    selectedArticleId !== 'all'
                        ? 'Analisi approfondita (Deep Dive) sulla notizia selezionata...'
                        : 'Elaborazione del follow-up e deep dive sulle fonti della libreria...'
                );

                const targetArticlesList = availableSources.map(s => s.article);
                const conversationHistory = turns.flatMap(t => [
                    { role: 'user' as const, text: t.query },
                    { role: 'assistant' as const, text: t.answer }
                ]);

                const deepDiveResult = await deepDiveLibraryAI(
                    {
                        followUpQuery: textToSearch,
                        targetArticles: targetArticlesList,
                        previousAnswer: latestTurn?.answer,
                        conversationHistory,
                        specificArticleId: selectedArticleId !== 'all' ? selectedArticleId : undefined
                    },
                    settings
                );

                const newTurn: ChatTurn = {
                    id: 'turn-' + Date.now(),
                    type: 'deep_dive',
                    query: textToSearch,
                    answer: deepDiveResult.answer,
                    retrievedArticles: deepDiveResult.retrievedArticles,
                    targetTitle: deepDiveResult.targetArticleTitle,
                    provider: deepDiveResult.provider,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                };

                const nextTurns = [...turns, newTurn];
                setTurns(nextTurns);
                setActiveMode('follow_up');
                persistConversationUpdate(nextTurns, 'follow_up', startConvId);
            } else {
                setLoadingMessage('Ricerca globale in tutta la libreria e sintesi AI...');

                const options: LibraryQueryOptions = {
                    timeRange,
                    scope,
                    category: selectedCategory !== 'all' ? selectedCategory : undefined,
                    excludedFeedIds: excludedFeedIds.size > 0 ? Array.from(excludedFeedIds) : undefined,
                    feeds
                };

                const result = await askLibraryAI(textToSearch, articles, settings, options);

                const newTurn: ChatTurn = {
                    id: 'turn-' + Date.now(),
                    type: 'global_search',
                    query: textToSearch,
                    answer: result.answer,
                    retrievedArticles: result.retrievedArticles,
                    provider: result.provider,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                };

                const nextTurns = [...turns, newTurn];
                setTurns(nextTurns);
                setActiveMode('follow_up');
                setSelectedArticleId('all');
                persistConversationUpdate(nextTurns, 'follow_up', startConvId);
            }
        } catch (err: any) {
            console.error('AskLibrary error:', err);
            setError(err?.message || 'Analisi fallita. Verifica la connessione di rete e le impostazioni dell\'API AI.');
        } finally {
            setIsLoading(false);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSearch();
        }
    };

    const handleQuickDeepDiveOnSource = (article: Article) => {
        setSelectedArticleId(article.id);
        setActiveMode('follow_up');
        setQuery(`Approfondisci i dettagli chiave e le cause di "${article.title.slice(0, 50)}"`);
        inputRef.current?.focus();
    };

    const handleQuickOnlineDeepDiveOnSource = (article: Article) => {
        setSelectedArticleId(article.id);
        setActiveMode('online_deep_dive');
        setQuery(`Quali sono gli ultimi sviluppi e approfondimenti online su "${article.title.slice(0, 50)}"?`);
        inputRef.current?.focus();
    };

    const handleNewConversation = () => {
        activeConversationIdRef.current = null;
        setActiveConversationId(null);
        setTurns([]);
        setActiveMode('new_topic');
        setSelectedArticleId('all');
        setPreviewSource(null);
        setPreviewExpanded(false);
        setError(null);
        setQuery('');
        saveActiveAskLibraryConversationId(null);
        if (typeof window !== 'undefined' && window.innerWidth < 960) {
            setShowHistory(false);
        }
        inputRef.current?.focus();
    };

    const handleSelectConversation = (conv: AskLibraryConversation) => {
        activeConversationIdRef.current = conv.id;
        setActiveConversationId(conv.id);
        setTurns(conv.turns);
        setActiveMode(conv.activeMode || 'follow_up');
        setTimeRange(conv.timeRange || 'all');
        setScope(conv.scope || 'all');
        setSelectedCategory(conv.selectedCategory || 'all');
        setExcludedFeedIds(new Set(conv.excludedFeedIds || []));
        setSelectedArticleId('all');
        setPreviewSource(null);
        setPreviewExpanded(false);
        setError(null);
        saveActiveAskLibraryConversationId(conv.id);
        if (typeof window !== 'undefined' && window.innerWidth < 960) {
            setShowHistory(false);
        }
    };

    const handleDeleteConversation = (convId: string) => {
        const nextList = conversationsRef.current.filter(c => c.id !== convId);
        let nextActiveId = activeConversationIdRef.current;

        if (convId === activeConversationIdRef.current) {
            if (nextList.length > 0) {
                const fallback = nextList[0];
                nextActiveId = fallback.id;
                setTurns(fallback.turns);
                setActiveMode(fallback.activeMode || 'follow_up');
                setTimeRange(fallback.timeRange || 'all');
                setScope(fallback.scope || 'all');
                setSelectedCategory(fallback.selectedCategory || 'all');
                setExcludedFeedIds(new Set(fallback.excludedFeedIds || []));
                setSelectedArticleId('all');
                setPreviewSource(null);
                setPreviewExpanded(false);
            } else {
                nextActiveId = null;
                setTurns([]);
                setActiveMode('new_topic');
                setSelectedArticleId('all');
                setPreviewSource(null);
                setPreviewExpanded(false);
            }
        }

        conversationsRef.current = nextList;
        activeConversationIdRef.current = nextActiveId;
        setConversations(nextList);
        setActiveConversationId(nextActiveId);
        saveAskLibraryConversations(nextList, nextActiveId);
    };

    const updateTurnsAndPersist = (updater: (prev: ChatTurn[]) => ChatTurn[]) => {
        setTurns(prev => {
            const nextTurns = updater(prev);
            persistConversationUpdate(nextTurns, activeMode);
            return nextTurns;
        });
    };

    const handleRemoveLibrarySource = (turnId: string, articleId: string) => {
        updateTurnsAndPersist(prev => prev.map(t => {
            if (t.id !== turnId) return t;
            const excluded = new Set(t.excludedSourceIds || []);
            if (excluded.has(articleId)) return t;
            excluded.add(articleId);
            return {
                ...t,
                excludedSourceIds: Array.from(excluded),
                isDirtySources: true
            };
        }));
        if (selectedArticleId === articleId) {
            setSelectedArticleId('all');
        }
    };

    const handleRestoreLibrarySource = (turnId: string, articleId: string) => {
        updateTurnsAndPersist(prev => prev.map(t => {
            if (t.id !== turnId) return t;
            return {
                ...t,
                excludedSourceIds: (t.excludedSourceIds || []).filter(id => id !== articleId),
                isDirtySources: true
            };
        }));
    };

    const handleRestoreAllLibrarySources = (turnId: string) => {
        updateTurnsAndPersist(prev => prev.map(t =>
            t.id === turnId ? { ...t, excludedSourceIds: [], isDirtySources: true } : t
        ));
    };

    const handleRemoveOnlineSource = (turnId: string, url: string) => {
        updateTurnsAndPersist(prev => prev.map(t => {
            if (t.id !== turnId) return t;
            const excluded = new Set(t.excludedOnlineUrls || []);
            if (excluded.has(url)) return t;
            excluded.add(url);
            return {
                ...t,
                excludedOnlineUrls: Array.from(excluded),
                isDirtySources: true
            };
        }));
    };

    const handleRestoreOnlineSource = (turnId: string, url: string) => {
        updateTurnsAndPersist(prev => prev.map(t => {
            if (t.id !== turnId) return t;
            return {
                ...t,
                excludedOnlineUrls: (t.excludedOnlineUrls || []).filter(u => u !== url),
                isDirtySources: true
            };
        }));
    };

    const handleRestoreAllOnlineSources = (turnId: string) => {
        updateTurnsAndPersist(prev => prev.map(t =>
            t.id === turnId ? { ...t, excludedOnlineUrls: [], isDirtySources: true } : t
        ));
    };

    const handleRegenerateTurn = async (turnId: string) => {
        const turnIdx = turns.findIndex(t => t.id === turnId);
        if (turnIdx === -1) return;
        const turn = turns[turnIdx];
        const prevTurn = turnIdx > 0 ? turns[turnIdx - 1] : undefined;
        const priorHistory = turns.slice(0, turnIdx).flatMap(t => [
            { role: 'user' as const, text: t.query },
            { role: 'assistant' as const, text: t.answer }
        ]);

        const activeLib = getActiveLibrarySources(turn);
        const activeWeb = getActiveOnlineSources(turn);

        if (turn.type === 'online_deep_dive' && activeWeb.length === 0) return;
        if (turn.type !== 'online_deep_dive' && activeLib.length === 0) return;

        setRegeneratingTurnId(turnId);
        setError(null);

        try {
            let result;
            if (turn.type === 'online_deep_dive') {
                result = await regenerateOnlineDeepDiveAI(
                    {
                        followUpQuery: turn.query,
                        keptSources: activeWeb,
                        targetArticleTitle: turn.targetTitle,
                        previousAnswer: prevTurn?.answer,
                        conversationHistory: priorHistory,
                        initialQuery: turns[0]?.query
                    },
                    settings
                );
            } else if (turn.type === 'deep_dive') {
                result = await deepDiveLibraryAI(
                    {
                        followUpQuery: turn.query,
                        targetArticles: activeLib.map(s => s.article),
                        previousAnswer: prevTurn?.answer,
                        conversationHistory: priorHistory
                    },
                    settings
                );
            } else {
                result = await regenerateLibraryReportAI(turn.query, activeLib, settings);
            }

            const newTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            updateTurnsAndPersist(prev => prev.map(t => {
                if (t.id !== turnId) return t;
                if (t.type === 'online_deep_dive') {
                    const indexByUrl = new Map((result.onlineSources || []).map(s => [s.url, s.index]));
                    const updatedSources = (t.onlineSources || []).map(s => ({
                        ...s,
                        index: indexByUrl.get(s.url) ?? s.index
                    }));
                    return {
                        ...t,
                        answer: result.answer,
                        provider: result.provider,
                        onlineSources: updatedSources,
                        isDirtySources: false,
                        timestamp: newTime
                    };
                }
                const indexById = new Map((result.retrievedArticles || []).map(r => [r.article.id, r.index]));
                const updatedArticles = (t.retrievedArticles || []).map(r => ({
                    ...r,
                    index: indexById.get(r.article.id) ?? r.index
                }));
                return {
                    ...t,
                    answer: result.answer,
                    provider: result.provider,
                    retrievedArticles: updatedArticles,
                    isDirtySources: false,
                    timestamp: newTime
                };
            }));
        } catch (err: any) {
            console.error('AskLibrary regenerate error:', err);
            setError(err?.message || 'Rigenerazione fallita. Verifica la connessione di rete e le impostazioni dell\'API AI.');
        } finally {
            setRegeneratingTurnId(null);
        }
    };

    const handleCopy = async (turn: ChatTurn) => {
        const activeWeb = getActiveOnlineSources(turn);
        const activeLib = getActiveLibrarySources(turn);
        let text = `# ${turn.query}\n\n${turn.answer}\n\n## Fonti citate\n`;
        if (turn.type === 'online_deep_dive' && activeWeb.length > 0) {
            activeWeb.forEach(s => {
                text += `[${s.index}] ${s.title} (${s.url}) — ${s.domain}\n`;
            });
        } else {
            activeLib.forEach(item => {
                text += `[${item.index}] ${item.article.title} (${item.article.link})\n`;
            });
        }

        await navigator.clipboard.writeText(text);
        setCopiedTurnId(turn.id);
        setTimeout(() => setCopiedTurnId(null), 2000);
    };

    const handleExportMarkdown = (turn: ChatTurn) => {
        const activeWeb = getActiveOnlineSources(turn);
        const activeLib = getActiveLibrarySources(turn);
        const today = new Date().toISOString().split('T')[0];
        const typeLabel = turn.type === 'online_deep_dive'
            ? 'Approfondimento Online (Web)'
            : turn.type === 'deep_dive'
                ? 'Deep Dive Follow-up (Libreria)'
                : 'Ricerca Globale (Libreria)';

        let md = `# SimonReads AI: ${turn.query}\n`;
        md += `*Tipo: ${typeLabel} | Generato il ${today} (${turn.provider.toUpperCase()})*\n\n`;
        if (turn.targetTitle) {
            md += `> **Focus notizia:** ${turn.targetTitle}\n\n`;
        }
        md += `## Sintesi / Risposta\n\n${turn.answer}\n\n`;

        if (turn.type === 'online_deep_dive' && activeWeb.length > 0) {
            md += `## Fonti Web Citate\n\n`;
            activeWeb.forEach(s => {
                md += `- **[${s.index}]** [${s.title}](${s.url}) — *${s.domain}*\n`;
            });
        } else if (activeLib.length > 0) {
            md += `## Fonti Libreria Citate\n\n`;
            activeLib.forEach(item => {
                const source = item.article.feedTitle || item.article.creator || 'RSS';
                md += `- **[${item.index}]** [${item.article.title}](${item.article.link}) — *${source}*\n`;
            });
        }

        const blob = new Blob([md], { type: 'text/markdown;charset=utf-8;' });
        downloadFile(blob, `SimonReads_Research_${today}.md`, 'text/markdown');
    };

    const currentLengthLabel = REPORT_LENGTH_LABELS[settings.askLibraryReportLength || 'medium'] || 'Medio';
    const currentDepthLabel = REPORT_DEPTH_LABELS[settings.askLibraryReportDepth || 'detailed'] || 'Dettagliato';

    const panelContent = (
        <div className={embedded ? 'ask-library-embedded' : 'ask-library-container'} onClick={embedded ? undefined : e => e.stopPropagation()}>
            {/* Header */}
            <div className="ask-library-header">
                <div className="ask-library-title">
                    {onOpenMobileMenu && (
                        <button
                            type="button"
                            className="ask-icon-btn ask-mobile-menu-btn"
                            onClick={onOpenMobileMenu}
                            title="Menu"
                            aria-label="Apri menu"
                        >
                            <Menu size={18} />
                        </button>
                    )}
                    <button
                        type="button"
                        className={`ask-icon-btn ask-history-toggle-btn ${showHistory ? 'active' : ''}`}
                        onClick={() => setShowHistory(prev => !prev)}
                        title={showHistory ? 'Nascondi cronologia' : 'Mostra cronologia'}
                        aria-label={showHistory ? 'Nascondi cronologia' : 'Mostra cronologia'}
                    >
                        <PanelLeft size={17} />
                        {conversations.length > 0 && (
                            <span className="ask-history-count-pill">{conversations.length}</span>
                        )}
                    </button>
                    <Sparkles size={20} className="sparkles-icon" />
                    <div className="ask-title-text">
                        <h2>Ask My Library</h2>
                        <p className="subtitle">Ricerca cross-feed, cronologia persistente e anteprima fonti</p>
                    </div>
                </div>
                <div className="ask-header-actions">
                    <button
                        type="button"
                        className="ask-reset-btn"
                        onClick={handleNewConversation}
                        title="Inizia una nuova conversazione (la precedente resta salvata nella cronologia)"
                    >
                        <Plus size={15} />
                        <span>Nuova chat</span>
                    </button>
                    <button
                        type="button"
                        className="ask-close-btn"
                        onClick={onClose}
                        title="Torna agli articoli"
                        aria-label="Chiudi Ask AI"
                    >
                        <X size={20} />
                    </button>
                </div>
            </div>

            {/* Workspace: History Sidebar + Chat Column + In-Panel Source Viewer */}
            <div className="ask-workspace">
                {/* Chronology Sidebar */}
                {showHistory && (
                    <aside className="ask-history-sidebar">
                        <div className="ask-history-header">
                            <span className="ask-history-title">
                                <History size={14} />
                                <span>Cronologia</span>
                            </span>
                            <button
                                type="button"
                                className="ask-history-new-btn"
                                onClick={handleNewConversation}
                                title="Nuova conversazione"
                            >
                                <Plus size={14} />
                            </button>
                        </div>

                        {conversations.length > 3 && (
                            <div className="ask-history-search-wrap">
                                <Search size={13} />
                                <input
                                    type="text"
                                    className="ask-history-search"
                                    placeholder="Cerca conversazioni..."
                                    value={historySearch}
                                    onChange={e => setHistorySearch(e.target.value)}
                                />
                                {historySearch && (
                                    <button
                                        type="button"
                                        className="ask-history-clear-search"
                                        onClick={() => setHistorySearch('')}
                                    >
                                        <X size={12} />
                                    </button>
                                )}
                            </div>
                        )}

                        <div className="ask-history-list">
                            {groupedHistory.length === 0 ? (
                                <div className="ask-history-empty">
                                    <MessageSquare size={22} />
                                    <span>
                                        {historySearch.trim()
                                            ? 'Nessuna chat trovata'
                                            : 'Le tue conversazioni verranno salvate qui'}
                                    </span>
                                </div>
                            ) : (
                                groupedHistory.map(group => (
                                    <div key={group.bucket} className="ask-history-group">
                                        <div className="ask-history-group-label">{group.bucket}</div>
                                        {group.items.map(conv => {
                                            const isActive = conv.id === activeConversationId;
                                            return (
                                                <div
                                                    key={conv.id}
                                                    className={`ask-history-item ${isActive ? 'active' : ''}`}
                                                    onClick={() => handleSelectConversation(conv)}
                                                    title={conv.title}
                                                >
                                                    <div className="ask-history-item-main">
                                                        <div className="ask-history-item-title">{conv.title}</div>
                                                        <div className="ask-history-item-meta">
                                                            <span>{formatHistoryTimestamp(conv.updatedAt)}</span>
                                                            <span>• {conv.turns.length} {conv.turns.length === 1 ? 'turno' : 'turni'}</span>
                                                        </div>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className="ask-history-delete-btn"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleDeleteConversation(conv.id);
                                                        }}
                                                        title="Elimina conversazione"
                                                        aria-label="Elimina conversazione"
                                                    >
                                                        <Trash2 size={13} />
                                                    </button>
                                                </div>
                                            );
                                        })}
                                    </div>
                                ))
                            )}
                        </div>
                    </aside>
                )}

                {/* Chat Column */}
                <div className="ask-chat-column">
                    {/* Filter bar for Global Search */}
                    {(turns.length === 0 || activeMode === 'new_topic') && (
                        <div className="ask-filters-bar">
                            <div className="filter-group">
                                <Clock size={14} />
                                <select
                                    value={timeRange}
                                    onChange={e => setTimeRange(e.target.value as any)}
                                    disabled={isLoading}
                                >
                                    <option value="all">Tutto l'archivio</option>
                                    <option value="last24h">Ultime 24 ore</option>
                                    <option value="last7d">Ultimi 7 giorni</option>
                                    <option value="last30d">Ultimi 30 giorni</option>
                                </select>
                            </div>

                            <div className="filter-group">
                                <Bookmark size={14} />
                                <select
                                    value={scope}
                                    onChange={e => setScope(e.target.value as any)}
                                    disabled={isLoading}
                                >
                                    <option value="all">Tutti gli articoli</option>
                                    <option value="saved">Solo salvati ⭐</option>
                                    <option value="unread">Solo non letti</option>
                                </select>
                            </div>

                            {categories.length > 0 && (
                                <div className="filter-group">
                                    <Filter size={14} />
                                    <select
                                        value={selectedCategory}
                                        onChange={e => setSelectedCategory(e.target.value)}
                                        disabled={isLoading}
                                    >
                                        <option value="all">Tutte le categorie</option>
                                        {categories.map(cat => (
                                            <option key={cat} value={cat}>{cat}</option>
                                        ))}
                                    </select>
                                </div>
                            )}

                            {feeds.length > 0 && (
                                <div className="feed-filter-wrapper" ref={feedFilterRef}>
                                    <button
                                        type="button"
                                        className={`feed-filter-trigger ${excludedFeedIds.size > 0 ? 'has-exclusions' : ''}`}
                                        onClick={() => setShowFeedFilter(prev => !prev)}
                                        disabled={isLoading}
                                    >
                                        <Rss size={13} />
                                        <span>
                                            {excludedFeedIds.size > 0
                                                ? `${excludedFeedIds.size} ${excludedFeedIds.size === 1 ? 'fonte esclusa' : 'fonti escluse'}`
                                                : 'Tutte le fonti'}
                                        </span>
                                        <ChevronDown size={13} />
                                    </button>

                                    {showFeedFilter && (
                                        <div className="feed-filter-popover">
                                            <div className="feed-filter-popover-top">
                                                <input
                                                    type="text"
                                                    className="feed-filter-search"
                                                    placeholder="Filtra fonti..."
                                                    value={feedFilterSearch}
                                                    onChange={e => setFeedFilterSearch(e.target.value)}
                                                    autoFocus
                                                />
                                                {excludedFeedIds.size > 0 && (
                                                    <button
                                                        type="button"
                                                        className="restore-all-btn"
                                                        onClick={() => setExcludedFeedIds(new Set())}
                                                    >
                                                        Ripristina
                                                    </button>
                                                )}
                                            </div>
                                            <div className="feed-filter-list">
                                                {visibleFeedsForFilter.length === 0 ? (
                                                    <div className="feed-filter-empty">Nessuna fonte trovata</div>
                                                ) : (
                                                    visibleFeedsForFilter.map(feed => {
                                                        const isIncluded = !excludedFeedIds.has(feed.id);
                                                        return (
                                                            <label key={feed.id} className="feed-filter-item">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={isIncluded}
                                                                    onChange={() => toggleFeedExcluded(feed.id)}
                                                                />
                                                                <span className="feed-filter-name">{feed.title}</span>
                                                            </label>
                                                        );
                                                    })
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            <span
                                className="report-pref-badge"
                                title="Modificabile in Impostazioni → AI → Ask My Library Preferences"
                            >
                                <SlidersHorizontal size={12} />
                                <span>{currentLengthLabel} • {currentDepthLabel}</span>
                            </span>
                        </div>
                    )}

                    {/* Main Content Area */}
                    <div className="ask-content-scroll">
                        {turns.length === 0 && !isLoading && (
                            <div className="ask-welcome-view">
                                <div className="welcome-hero">
                                    <div className="hero-icon-glow">
                                        <Sparkles size={34} />
                                    </div>
                                    <h3>Cosa vuoi scoprire nella tua libreria?</h3>
                                    <p>Fai una domanda per esplorare e sintetizzare gli articoli presenti in tutti i tuoi feed. Le conversazioni restano salvate automaticamente.</p>
                                </div>

                                <div className="ask-suggestions">
                                    <span className="suggestions-label">Domande suggerite:</span>
                                    <div className="suggestion-chips">
                                        {SUGGESTIONS.map((suggestion, idx) => (
                                            <button
                                                key={idx}
                                                className="chip"
                                                onClick={() => {
                                                    setQuery(suggestion);
                                                    handleSearch(suggestion, 'new_topic');
                                                }}
                                            >
                                                <Compass size={14} />
                                                <span>{suggestion}</span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        )}

                        {turns.length > 0 && (
                            <div className="ask-turns-thread">
                                {turns.map(turn => (
                                    <div key={turn.id} className="turn-card">
                                        {/* User Question Bubble */}
                                        <div className="turn-user-box">
                                            <div className="turn-header-line">
                                                {turn.type === 'online_deep_dive' ? (
                                                    <span className="mode-badge online-deep-dive">
                                                        <Globe size={13} />
                                                        Approfondimento Online (Web)
                                                        {turn.targetTitle && ` • ${turn.targetTitle.slice(0, 35)}...`}
                                                    </span>
                                                ) : turn.type === 'deep_dive' ? (
                                                    <span className="mode-badge deep-dive">
                                                        <Target size={13} />
                                                        Deep Dive Libreria
                                                        {turn.targetTitle && ` • ${turn.targetTitle.slice(0, 35)}...`}
                                                    </span>
                                                ) : (
                                                    <span className="mode-badge global">
                                                        <Layers size={13} />
                                                        Ricerca Globale
                                                    </span>
                                                )}
                                                <span className="turn-time">{turn.timestamp}</span>
                                            </div>
                                            <p className="turn-query-text">{turn.query}</p>
                                        </div>

                                        {/* AI Response Card */}
                                        <div className={`turn-ai-card ${regeneratingTurnId === turn.id ? 'regenerating' : ''}`}>
                                            <div className="ai-meta-bar">
                                                <span className="provider-badge">
                                                    <Sparkles size={12} />
                                                    {turn.provider.toUpperCase()}
                                                </span>
                                                <div className="turn-actions">
                                                    <button
                                                        className="turn-action-btn"
                                                        onClick={() => handleCopy(turn)}
                                                        title="Copia risposta"
                                                    >
                                                        {copiedTurnId === turn.id ? <Check size={14} /> : <Copy size={14} />}
                                                        <span>{copiedTurnId === turn.id ? 'Copiato' : 'Copia'}</span>
                                                    </button>
                                                    <button
                                                        className="turn-action-btn"
                                                        onClick={() => handleExportMarkdown(turn)}
                                                        title="Esporta come Markdown"
                                                    >
                                                        <FileText size={14} />
                                                        <span>Esporta</span>
                                                    </button>
                                                </div>
                                            </div>

                                            <div className="ai-markdown-content markdown-body">
                                                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                                    {turn.answer}
                                                </ReactMarkdown>
                                            </div>

                                            {/* Web Sources for Online Deep Dive */}
                                            {turn.onlineSources && turn.onlineSources.length > 0 && (() => {
                                                const activeWeb = getActiveOnlineSources(turn);
                                                const excludedSet = new Set(turn.excludedOnlineUrls || []);
                                                const excludedWeb = turn.onlineSources.filter(s => excludedSet.has(s.url));
                                                const totalWeb = turn.onlineSources.length;
                                                const isRegenThis = regeneratingTurnId === turn.id;
                                                return (
                                                    <div className="turn-sources-box online">
                                                        <div className="sources-header">
                                                            <div className="sources-header-left">
                                                                <span>
                                                                    🌐 Fonti Web online ({excludedWeb.length > 0 ? `${activeWeb.length}/${totalWeb}` : activeWeb.length})
                                                                </span>
                                                                <span className="sources-hint">Clicca per leggere qui accanto o rimuovi per focalizzare il report</span>
                                                            </div>
                                                            {turn.isDirtySources && activeWeb.length > 0 && (
                                                                <button
                                                                    type="button"
                                                                    className="regenerate-report-btn"
                                                                    onClick={() => handleRegenerateTurn(turn.id)}
                                                                    disabled={isLoading || regeneratingTurnId !== null}
                                                                >
                                                                    <RefreshCw size={13} className={isRegenThis ? 'spin-icon' : ''} />
                                                                    <span>{isRegenThis ? 'Rigenerazione...' : 'Rigenera report'}</span>
                                                                </button>
                                                            )}
                                                        </div>

                                                        {activeWeb.length === 0 ? (
                                                            <div className="sources-empty-notice">
                                                                Tutte le fonti web sono state rimosse. Ripristina almeno una fonte per rigenerare il report.
                                                            </div>
                                                        ) : (
                                                            <div className="turn-sources-grid">
                                                                {activeWeb.map(source => {
                                                                    const isPreviewing = previewSource?.kind === 'web' && previewSource.source.url === source.url;
                                                                    return (
                                                                        <div
                                                                            key={`${source.index}-${source.url}`}
                                                                            className={`source-mini-card online-card ${isPreviewing ? 'previewing' : ''}`}
                                                                            onClick={() => setPreviewSource({ kind: 'web', source })}
                                                                            title={`Apri anteprima di ${source.url}`}
                                                                        >
                                                                            <div className="source-clickable-content">
                                                                                <span className="source-num online-num">[{source.index}]</span>
                                                                                <div className="source-texts">
                                                                                    <div className="source-title-row">
                                                                                        <h5 className="source-title">{source.title}</h5>
                                                                                        <ExternalLink size={13} className="ext-icon" />
                                                                                    </div>
                                                                                    <div className="source-sub">
                                                                                        <span className="online-domain-badge">{source.domain}</span>
                                                                                        {source.snippet && (
                                                                                            <span className="source-snippet-text"> • {source.snippet.slice(0, 95)}...</span>
                                                                                        )}
                                                                                    </div>
                                                                                </div>
                                                                            </div>
                                                                            <button
                                                                                type="button"
                                                                                className="source-remove-btn"
                                                                                onClick={(e) => {
                                                                                    e.stopPropagation();
                                                                                    handleRemoveOnlineSource(turn.id, source.url);
                                                                                }}
                                                                                title="Rimuovi fonte dal report"
                                                                                aria-label="Rimuovi fonte dal report"
                                                                            >
                                                                                <X size={13} />
                                                                            </button>
                                                                        </div>
                                                                    );
                                                                })}
                                                            </div>
                                                        )}

                                                        {excludedWeb.length > 0 && (
                                                            <div className="excluded-sources-bar">
                                                                <span className="excluded-label">Escluse ({excludedWeb.length}):</span>
                                                                {excludedWeb.map(source => (
                                                                    <button
                                                                        key={source.url}
                                                                        type="button"
                                                                        className="excluded-source-chip"
                                                                        onClick={() => handleRestoreOnlineSource(turn.id, source.url)}
                                                                        title="Ripristina questa fonte"
                                                                    >
                                                                        <Plus size={12} />
                                                                        <span>{source.title.slice(0, 32)}{source.title.length > 32 ? '…' : ''}</span>
                                                                    </button>
                                                                ))}
                                                                <button
                                                                    type="button"
                                                                    className="restore-all-btn"
                                                                    onClick={() => handleRestoreAllOnlineSources(turn.id)}
                                                                >
                                                                    Ripristina tutte
                                                                </button>
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })()}

                                            {/* Library Sources */}
                                            {turn.retrievedArticles && turn.retrievedArticles.length > 0 && (() => {
                                                const activeLib = getActiveLibrarySources(turn);
                                                const excludedSet = new Set(turn.excludedSourceIds || []);
                                                const excludedLib = turn.retrievedArticles.filter(item => excludedSet.has(item.article.id));
                                                const totalLib = turn.retrievedArticles.length;
                                                const isRegenThis = regeneratingTurnId === turn.id;
                                                return (
                                                    <div className="turn-sources-box">
                                                        <div className="sources-header">
                                                            <div className="sources-header-left">
                                                                <span>
                                                                    📚 Fonti libreria collegate ({excludedLib.length > 0 ? `${activeLib.length}/${totalLib}` : activeLib.length})
                                                                </span>
                                                                <span className="sources-hint">Clicca per aprire qui accanto senza chiudere la chat</span>
                                                            </div>
                                                            {turn.isDirtySources && activeLib.length > 0 && (
                                                                <button
                                                                    type="button"
                                                                    className="regenerate-report-btn"
                                                                    onClick={() => handleRegenerateTurn(turn.id)}
                                                                    disabled={isLoading || regeneratingTurnId !== null}
                                                                >
                                                                    <RefreshCw size={13} className={isRegenThis ? 'spin-icon' : ''} />
                                                                    <span>{isRegenThis ? 'Rigenerazione...' : 'Rigenera report'}</span>
                                                                </button>
                                                            )}
                                                        </div>

                                                        {activeLib.length === 0 ? (
                                                            <div className="sources-empty-notice">
                                                                Tutte le fonti sono state rimosse. Ripristina almeno una fonte per rigenerare il report.
                                                            </div>
                                                        ) : (
                                                            <div className="turn-sources-grid">
                                                                {activeLib.map(item => {
                                                                    const isPreviewing = previewSource?.kind === 'article' && previewSource.article.id === item.article.id;
                                                                    return (
                                                                        <div
                                                                            key={item.article.id}
                                                                            className={`source-mini-card ${selectedArticleId === item.article.id ? 'active-target' : ''} ${isPreviewing ? 'previewing' : ''}`}
                                                                        >
                                                                            <div
                                                                                className="source-clickable-content"
                                                                                onClick={() => {
                                                                                    const live = articles.find(a => a.id === item.article.id) || item.article;
                                                                                    setPreviewSource({ kind: 'article', article: live });
                                                                                }}
                                                                                title="Apri articolo qui accanto"
                                                                            >
                                                                                <span className="source-num">[{item.index}]</span>
                                                                                <div className="source-texts">
                                                                                    <div className="source-title-row">
                                                                                        <h5 className="source-title">{item.article.title}</h5>
                                                                                    </div>
                                                                                    <div className="source-sub">
                                                                                        <span>{item.article.feedTitle || 'Feed RSS'}</span>
                                                                                        {item.article.pubDate && (
                                                                                            <span> • {new Date(item.article.pubDate).toLocaleDateString()}</span>
                                                                                        )}
                                                                                    </div>
                                                                                </div>
                                                                            </div>

                                                                            <div className="source-actions-group">
                                                                                <button
                                                                                    className="source-deep-dive-btn"
                                                                                    onClick={() => handleQuickDeepDiveOnSource(item.article)}
                                                                                    title="Approfondisci questa notizia nella libreria"
                                                                                >
                                                                                    <Target size={13} />
                                                                                    <span>Deep Dive</span>
                                                                                </button>
                                                                                <button
                                                                                    className="source-online-dive-btn"
                                                                                    onClick={() => handleQuickOnlineDeepDiveOnSource(item.article)}
                                                                                    title="Cerca un approfondimento online sul Web per questa notizia"
                                                                                >
                                                                                    <Globe size={13} />
                                                                                    <span>Web Dive</span>
                                                                                </button>
                                                                                <button
                                                                                    type="button"
                                                                                    className="source-remove-btn"
                                                                                    onClick={(e) => {
                                                                                        e.stopPropagation();
                                                                                        handleRemoveLibrarySource(turn.id, item.article.id);
                                                                                    }}
                                                                                    title="Rimuovi fonte dal report"
                                                                                    aria-label="Rimuovi fonte dal report"
                                                                                >
                                                                                    <X size={13} />
                                                                                </button>
                                                                            </div>
                                                                        </div>
                                                                    );
                                                                })}
                                                            </div>
                                                        )}

                                                        {excludedLib.length > 0 && (
                                                            <div className="excluded-sources-bar">
                                                                <span className="excluded-label">Escluse ({excludedLib.length}):</span>
                                                                {excludedLib.map(item => (
                                                                    <button
                                                                        key={item.article.id}
                                                                        type="button"
                                                                        className="excluded-source-chip"
                                                                        onClick={() => handleRestoreLibrarySource(turn.id, item.article.id)}
                                                                        title="Ripristina questa fonte"
                                                                    >
                                                                        <Plus size={12} />
                                                                        <span>{item.article.title.slice(0, 32)}{item.article.title.length > 32 ? '…' : ''}</span>
                                                                    </button>
                                                                ))}
                                                                <button
                                                                    type="button"
                                                                    className="restore-all-btn"
                                                                    onClick={() => handleRestoreAllLibrarySources(turn.id)}
                                                                >
                                                                    Ripristina tutte
                                                                </button>
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })()}
                                        </div>
                                    </div>
                                ))}
                                <div ref={turnsEndRef} />
                            </div>
                        )}

                        {isLoading && (
                            <div className="ask-loading-box">
                                <div className="loading-orbit">
                                    <Sparkles size={24} className="spin-icon" />
                                </div>
                                <div className="loading-texts">
                                    <h4>{loadingMessage}</h4>
                                    <p>L'AI sta analizzando i contenuti...</p>
                                </div>
                            </div>
                        )}

                        {error && !isLoading && (
                            <div className="ask-error-box">
                                <AlertCircle size={20} />
                                <div>
                                    <strong>Operazione fallita</strong>
                                    <p>{error}</p>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Bottom Interactive Bar */}
                    <div className="ask-bottom-panel">
                        {turns.length > 0 && (
                            <div className="ask-mode-tabs">
                                <button
                                    className={`mode-tab-btn mode-tab-followup ${activeMode === 'follow_up' ? 'active' : ''}`}
                                    onClick={() => setActiveMode('follow_up')}
                                    disabled={isLoading}
                                >
                                    <Target size={15} />
                                    <span>🎯 Deep Dive (Libreria)</span>
                                </button>
                                <button
                                    className={`mode-tab-btn mode-tab-online ${activeMode === 'online_deep_dive' ? 'active' : ''}`}
                                    onClick={() => setActiveMode('online_deep_dive')}
                                    disabled={isLoading}
                                >
                                    <Globe size={15} />
                                    <span>🌐 Approfondimento Online (Web)</span>
                                </button>
                                <button
                                    className={`mode-tab-btn mode-tab-newtopic ${activeMode === 'new_topic' ? 'active' : ''}`}
                                    onClick={() => setActiveMode('new_topic')}
                                    disabled={isLoading}
                                >
                                    <Layers size={15} />
                                    <span>🔄 Nuovo argomento</span>
                                </button>
                            </div>
                        )}

                        {turns.length > 0 && (activeMode === 'follow_up' || activeMode === 'online_deep_dive') && availableSources.length > 0 && (
                            <div className={`deep-dive-context-bar ${activeMode === 'online_deep_dive' ? 'online-bar' : ''}`}>
                                <span className="context-label">
                                    <CornerDownRight size={14} />
                                    <strong>
                                        {activeMode === 'online_deep_dive' ? 'Notizia da approfondire online:' : 'Focus Deep Dive:'}
                                    </strong>
                                </span>
                                <select
                                    className="deep-dive-target-select"
                                    value={selectedArticleId}
                                    onChange={e => setSelectedArticleId(e.target.value)}
                                    disabled={isLoading}
                                >
                                    <option value="all">
                                        🌟 Tutte le fonti collegate ({availableSources.length} articoli)
                                    </option>
                                    {availableSources.map(item => (
                                        <option key={item.article.id} value={item.article.id}>
                                            [{item.index}] {item.article.title.slice(0, 60)}...
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <div className="ask-input-box">
                            <div className="input-icon-slot">
                                {activeMode === 'online_deep_dive' && turns.length > 0 ? (
                                    <Globe size={18} className="online-input-icon" />
                                ) : activeMode === 'follow_up' && turns.length > 0 ? (
                                    <Target size={18} className="target-input-icon" />
                                ) : (
                                    <Search size={18} className="search-input-icon" />
                                )}
                            </div>
                            <input
                                ref={inputRef}
                                type="text"
                                value={query}
                                onChange={e => setQuery(e.target.value)}
                                onKeyDown={handleKeyDown}
                                placeholder={
                                    activeMode === 'online_deep_dive' && turns.length > 0
                                        ? selectedArticleId !== 'all'
                                            ? "Fai una domanda di approfondimento online su questa notizia..."
                                            : "Chiedi un approfondimento online sul Web..."
                                        : activeMode === 'follow_up' && turns.length > 0
                                            ? selectedArticleId !== 'all'
                                                ? "Fai un deep dive su questo articolo..."
                                                : "Chiedi un approfondimento sulle fonti..."
                                            : "Fai una domanda sui tuoi feed..."
                                }
                                disabled={isLoading}
                            />
                            <button
                                className={`ask-action-submit-btn ${
                                    activeMode === 'online_deep_dive' && turns.length > 0
                                        ? 'online-dive-btn'
                                        : activeMode === 'follow_up' && turns.length > 0
                                            ? 'deep-dive-btn'
                                            : 'global-search-btn'
                                }`}
                                onClick={() => handleSearch()}
                                disabled={!query.trim() || isLoading}
                            >
                                {isLoading ? (
                                    <RefreshCw size={17} className="spin-icon" />
                                ) : activeMode === 'online_deep_dive' && turns.length > 0 ? (
                                    <>
                                        <Globe size={16} />
                                        <span>Cerca Online</span>
                                    </>
                                ) : activeMode === 'follow_up' && turns.length > 0 ? (
                                    <>
                                        <Target size={16} />
                                        <span>Deep Dive</span>
                                    </>
                                ) : (
                                    <>
                                        <Sparkles size={16} />
                                        <span>{turns.length > 0 ? 'Cerca Globale' : 'Chiedi all\'AI'}</span>
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </div>

                {/* In-Panel Source Viewer */}
                {previewSource && (
                    <section className={`ask-source-viewer-pane ${previewExpanded ? 'expanded' : ''}`}>
                        <div className="ask-source-viewer-header">
                            <button
                                type="button"
                                className="ask-source-back-btn"
                                onClick={() => { setPreviewSource(null); setPreviewExpanded(false); }}
                            >
                                <ArrowLeft size={15} />
                                <span>Chiudi anteprima</span>
                            </button>

                            <span className="ask-source-viewer-badge">
                                {previewSource.kind === 'article' ? 'Articolo libreria' : previewSource.source.domain}
                            </span>

                            <div className="ask-source-viewer-actions">
                                <button
                                    type="button"
                                    className="ask-icon-btn"
                                    onClick={() => setPreviewExpanded(prev => !prev)}
                                    title={previewExpanded ? 'Vista divisa' : 'Espandi anteprima'}
                                >
                                    {previewExpanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                                </button>
                                <button
                                    type="button"
                                    className="ask-icon-btn"
                                    onClick={() => {
                                        if (previewSource.kind === 'article' && livePreviewArticle) {
                                            onSelectArticle(livePreviewArticle);
                                        } else if (previewSource.kind === 'web') {
                                            openExternalUrl(previewSource.source.url);
                                        }
                                    }}
                                    title={previewSource.kind === 'article' ? 'Apri nel lettore principale' : 'Apri nel browser esterno'}
                                >
                                    <ExternalLink size={15} />
                                </button>
                            </div>
                        </div>

                        <div className="ask-source-viewer-body">
                            {previewSource.kind === 'article' && livePreviewArticle ? (
                                <ArticleView
                                    article={livePreviewArticle}
                                    feed={feeds.find(f => f.id === livePreviewArticle.feedId)}
                                    feeds={feeds}
                                    settings={settings}
                                    allArticles={articles}
                                    onClose={() => { setPreviewSource(null); setPreviewExpanded(false); }}
                                    onDelete={(id) => {
                                        onDeleteArticle?.(id);
                                        setPreviewSource(null);
                                        setPreviewExpanded(false);
                                    }}
                                    onToggleSaved={onToggleSaved}
                                    onSelectArticle={(nextArt) => setPreviewSource({ kind: 'article', article: nextArt })}
                                />
                            ) : previewSource.kind === 'web' ? (
                                isElectron() ? (
                                    // @ts-ignore - Electron webview tag
                                    <webview
                                        key={previewSource.source.url}
                                        src={previewSource.source.url}
                                        className="ask-source-webview"
                                        allowpopups={'true' as any}
                                        webpreferences="nativeWindowOpen=yes, contextIsolation=no, nodeIntegration=no, sandbox=no"
                                    />
                                ) : Capacitor.isNativePlatform() ? (
                                    <div className="ask-source-web-fallback">
                                        <Globe size={40} />
                                        <h4>{previewSource.source.title}</h4>
                                        <p>Su mobile le pagine esterne si aprono nel browser integrato per motivi di sicurezza.</p>
                                        <button
                                            type="button"
                                            className="ask-action-submit-btn online-dive-btn"
                                            onClick={() => openExternalUrl(previewSource.source.url)}
                                        >
                                            <ExternalLink size={15} />
                                            <span>Apri nel browser</span>
                                        </button>
                                    </div>
                                ) : (
                                    <iframe
                                        key={previewSource.source.url}
                                        src={previewSource.source.url}
                                        className="ask-source-webview"
                                        title={previewSource.source.title}
                                        sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
                                    />
                                )
                            ) : null}
                        </div>
                    </section>
                )}
            </div>
        </div>
    );

    if (embedded) {
        return panelContent;
    }

    return (
        <div className="ask-library-overlay" onClick={onClose}>
            {panelContent}
        </div>
    );
}
