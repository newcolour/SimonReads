import { Article, AppSettings } from '../types';
import { summarizeArticle } from '../summaryService';
import { fetchRelatedArticles } from '../relatedArticlesService';
import { safeFetch } from '../utils/fetchUtils';
import { scoreAndSortArticles, buildNewsreelScoringPrompt } from './newsreelRankingService';

// Global & per-source state for background newsreel generation
export interface NewsreelState {
    isGenerating: boolean;
    summary: string | null;
    articleHash: string | null;
    error: string | null;
    progress: string;
    generatedAt: number | null;
}

const GLOBAL_STORAGE_KEY = 'simonreads_daily_newsreel';
const SOURCE_STORAGE_PREFIX = 'simonreads_daily_newsreel_feed_';

function getScopeKey(feedId?: string | null): string {
    return feedId || 'global';
}

function getStorageKey(feedId?: string | null): string {
    return feedId ? `${SOURCE_STORAGE_PREFIX}${feedId}` : GLOBAL_STORAGE_KEY;
}

function createEmptyState(): NewsreelState {
    return {
        isGenerating: false,
        summary: null,
        articleHash: null,
        error: null,
        progress: '',
        generatedAt: null
    };
}

function loadPersistedNewsreel(feedId?: string | null): Partial<NewsreelState> {
    try {
        const stored = localStorage.getItem(getStorageKey(feedId));
        if (stored) {
            const data = JSON.parse(stored);
            if (data && data.summary) {
                return {
                    summary: data.summary,
                    articleHash: data.articleHash || null,
                    generatedAt: data.generatedAt || null
                };
            }
        }
    } catch (e) {
        console.error('Failed to load newsreel from localStorage', e);
    }
    return {};
}

function persistNewsreel(state: NewsreelState, feedId?: string | null) {
    try {
        const key = getStorageKey(feedId);
        if (state.summary) {
            localStorage.setItem(key, JSON.stringify({
                summary: state.summary,
                articleHash: state.articleHash,
                generatedAt: state.generatedAt
            }));
        } else {
            localStorage.removeItem(key);
        }
    } catch (e) {
        console.error('Failed to persist newsreel to localStorage', e);
    }
}

const stateMap = new Map<string, NewsreelState>();

function getOrInitScopeState(feedId?: string | null): NewsreelState {
    const scopeKey = getScopeKey(feedId);
    let existing = stateMap.get(scopeKey);
    if (!existing) {
        const persisted = loadPersistedNewsreel(feedId);
        existing = {
            ...createEmptyState(),
            summary: persisted.summary || null,
            articleHash: persisted.articleHash || null,
            generatedAt: persisted.generatedAt || null
        };
        stateMap.set(scopeKey, existing);
    }
    return existing;
}

// Initialize global scope eagerly so existing subscribers have initial state ready
getOrInitScopeState(null);

// Listeners for state changes
type StateListener = (state: NewsreelState, feedId: string | null, feedTitle?: string) => void;
const listeners: Set<StateListener> = new Set();

export function getNewsreelState(feedId?: string | null): NewsreelState {
    return { ...getOrInitScopeState(feedId) };
}

export function subscribeToNewsreel(listener: StateListener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function notifyListeners(feedId: string | null, feedTitle?: string) {
    const state = getNewsreelState(feedId);
    listeners.forEach(listener => listener(state, feedId, feedTitle));
}

function updateState(updates: Partial<NewsreelState>, feedId: string | null = null, feedTitle?: string) {
    const scopeKey = getScopeKey(feedId);
    const current = getOrInitScopeState(feedId);
    const next = { ...current, ...updates };
    stateMap.set(scopeKey, next);
    notifyListeners(feedId, feedTitle);
    return next;
}

export function clearNewsreelCache(feedId?: string | null) {
    const normalizedFeedId = feedId || null;
    try {
        localStorage.removeItem(getStorageKey(normalizedFeedId));
    } catch (e) {
        console.error('Failed to remove newsreel from localStorage', e);
    }
    updateState({
        summary: null,
        articleHash: null,
        error: null,
        generatedAt: null
    }, normalizedFeedId);
}

export async function generateNewsreelInBackground(
    articles: Article[],
    settings: AppSettings,
    isDailyNewsreel: boolean,
    force: boolean = false,
    feedId: string | null = null,
    feedTitle?: string
): Promise<void> {
    if (articles.length === 0) return;

    const normalizedFeedId = feedId || null;
    const scopeState = getOrInitScopeState(normalizedFeedId);
    const formatProgress = (msg: string) => feedTitle ? `${feedTitle}: ${msg}` : msg;

    // Check if already generating for this scope - never start duplicate generation
    if (scopeState.isGenerating) {
        console.log(`⏳ Newsreel generation already in progress for ${getScopeKey(normalizedFeedId)}, skipping trigger`);
        return;
    }

    // Check if we already have a generated summary - only regenerate on explicit button push
    if (scopeState.summary && !force) {
        console.log(`✅ Newsreel summary already generated for ${getScopeKey(normalizedFeedId)}. Regeneration requires manual button push.`);
        return;
    }

    // Create article hash
    const articleHash = articles.map(a => a.id).sort().join('|');

    updateState({
        isGenerating: true,
        error: null,
        progress: formatProgress('Starting newsreel generation...'),
        articleHash: articleHash
    }, normalizedFeedId, feedTitle);

    try {
        // Build effective settings for newsreel
        const useNewsreelAI = settings.newsreelUseGlobalAI === false;

        console.log('🔍 Newsreel Settings Debug:', {
            useNewsreelAI,
            globalProvider: settings.aiProvider,
            newsreelProvider: settings.newsreelAiProvider,
            newsreelUseGlobalAI: settings.newsreelUseGlobalAI,
            fullSettings: settings,
            isDailyNewsreel
        });

        const effectiveSettings: AppSettings = useNewsreelAI ? {
            ...settings,
            aiProvider: settings.newsreelAiProvider || 'gemini',
            geminiApiKey: settings.newsreelGeminiApiKey || settings.geminiApiKey,
            geminiModel: settings.newsreelGeminiModel || settings.geminiModel || 'gemini-2.5-flash',
            openaiApiKey: settings.newsreelOpenaiApiKey || settings.openaiApiKey,
            openaiModel: settings.newsreelOpenaiModel || settings.openaiModel || 'gpt-4o-mini',
            claudeApiKey: settings.newsreelClaudeApiKey || settings.claudeApiKey,
            claudeModel: settings.newsreelClaudeModel || settings.claudeModel || 'claude-3-haiku-20240307',
            ollamaUrl: settings.newsreelOllamaUrl || settings.ollamaUrl || 'http://localhost:11434',
            ollamaModel: settings.newsreelOllamaModel || settings.ollamaModel || 'llama3',
        } : {
            ...settings,
            // Use global AI settings as-is (including Ollama)
        };

        updateState({ progress: formatProgress(`Ranking and fetching ${articles.length} articles...`) }, normalizedFeedId, feedTitle);

        // Pre-rank candidate articles by heuristic importance (clustering, recency, impact signals)
        const rankedArticles = scoreAndSortArticles(articles);

        // Fetch article contents
        const targetTotalChars = 500000;
        const charsPerArticle = Math.max(2000, Math.floor(targetTotalChars / rankedArticles.length));

        const articleContents = await Promise.all(
            rankedArticles.map(async (article) => {
                try {
                    let html = '';
                    const ipcRenderer = (window as any).ipcRenderer;

                    if (ipcRenderer) {
                        const result = await ipcRenderer.invoke('fetch-url', article.link);
                        if (result.success) {
                            html = result.content;
                        } else {
                            const response = await safeFetch(article.link);
                            html = await response.text();
                        }
                    } else {
                        const response = await safeFetch(article.link);
                        html = await response.text();
                    }

                    const parser = new DOMParser();
                    const doc = parser.parseFromString(html, 'text/html');
                    doc.querySelectorAll('script, style, nav, header, footer, aside').forEach(el => el.remove());
                    const textContent = doc.body.textContent || '';
                    const cleanedContent = textContent.replace(/\s+/g, ' ').trim().slice(0, charsPerArticle);

                    return {
                        title: article.title,
                        content: cleanedContent,
                        url: article.link
                    };
                } catch (err) {
                    return {
                        title: article.title,
                        content: (article.content || article.contentSnippet || '').slice(0, charsPerArticle),
                        url: article.link
                    };
                }
            })
        );

        updateState({ progress: formatProgress('Evaluating importance and generating AI digest...') }, normalizedFeedId, feedTitle);

        const combinedContent = articleContents.map((item, index) => {
            return `Article ${index + 1}: ${item.title}\nURL: ${item.url}\n${item.content}`;
        }).join('\n\n---\n\n');

        const targetLanguage = effectiveSettings.summaryLanguage || 'English';
        const instruction = buildNewsreelScoringPrompt(rankedArticles.length, targetLanguage, feedTitle);

        let result = await summarizeArticle(combinedContent, effectiveSettings.geminiApiKey || '', effectiveSettings, instruction);

        updateState({ progress: formatProgress('Adding related articles...') }, normalizedFeedId, feedTitle);

        // Post-process to add "To know more" sections
        const queryRegex = /SEARCH_QUERY: (.*)/g;
        let match;
        const replacements: { fullMatch: string; query: string }[] = [];

        while ((match = queryRegex.exec(result)) !== null) {
            replacements.push({ fullMatch: match[0], query: match[1].trim() });
        }

        for (const { fullMatch, query } of replacements) {
            try {
                const related = await fetchRelatedArticles(query);
                if (related.length > 0) {
                    const relatedMd = `\n\n**To know more:**\n` +
                        related.map(r => `- [${r.title} (${r.source})](${r.url})`).join('\n');
                    result = result.replace(fullMatch, relatedMd);
                } else {
                    result = result.replace(fullMatch, '');
                }
            } catch (e) {
                result = result.replace(fullMatch, '');
            }
        }

        const completedState = updateState({
            isGenerating: false,
            summary: result,
            error: null,
            progress: formatProgress('Newsreel ready!'),
            generatedAt: Date.now()
        }, normalizedFeedId, feedTitle);
        persistNewsreel(completedState, normalizedFeedId);

        console.log(`✅ Background newsreel generation complete (${getScopeKey(normalizedFeedId)})`);

    } catch (err: any) {
        updateState({
            isGenerating: false,
            error: err.message,
            progress: ''
        }, normalizedFeedId, feedTitle);
        console.error('❌ Background newsreel generation failed:', err);
    }
}
