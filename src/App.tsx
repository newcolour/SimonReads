import { useState, useEffect, useCallback, useMemo, useRef, useDeferredValue, lazy, Suspense } from 'react';
import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { NavigationBar } from '@hugotomazi/capacitor-navigation-bar';
import { Badge } from '@capawesome/capacitor-badge';
import { Feed, Article, AppSettings } from './types';
import { fetchFeedConditional, fetchFeedIcon, fetchFeedDetails } from './rssService';
import { storage } from './storage';
import Sidebar from './components/Sidebar';
import ArticleList from './components/ArticleList';
import ArticleView from './components/ArticleView';
import Toolbar from './components/Toolbar';
import ModernLayout from './components/ModernLayout';
import { parseOpml } from './importService';
import { NotificationService } from './services/notificationService';
import { KeywordAlertService } from './services/keywordAlertService';
import { FeedHealthService } from './services/feedHealthService';
import { usePersonalityAutoSwitch } from './hooks/usePersonality';
import { generateNewsreelInBackground, getNewsreelState, subscribeToNewsreel } from './services/newsreelService';
import { useAudioQueue } from './contexts/AudioPlayerContext';
import { applyFontSettings } from './utils/fontUtils';
import { getLanguageConfig } from './utils/languageUtils';
import { ReadStateEntry, reconcileFetchedArticles, runWithConcurrency } from './utils/articleIdentity';
import './App.css';

const Newsreel = lazy(() => import('./components/Newsreel'));
const WelcomeTour = lazy(() => import('./components/WelcomeTour'));
const AskLibrary = lazy(() => import('./components/AskLibrary'));

function App() {
    const { openDriveMode } = useAudioQueue();
    const [feeds, setFeeds] = useState<Feed[]>([]);
    const [articles, setArticles] = useState<Article[]>([]);
    const [selectedFeedId, setSelectedFeedId] = useState<string | null>(null);
    const [selectedArticle, setSelectedArticle] = useState<Article | null>(null);
    const [selectedArticleIds, setSelectedArticleIds] = useState<Set<string>>(new Set());
    const [showNewsreel, setShowNewsreel] = useState(false);
    const [showDailyNewsreel, setShowDailyNewsreel] = useState(false);
    const [dailyNewsreelFeedId, setDailyNewsreelFeedId] = useState<string | null>(null);
    const [settings, setSettings] = useState<AppSettings>({
        autoRefreshInterval: 0,
        retentionPeriod: 30,
        theme: 'system',
        font: 'system-ui',
        fontSize: 'medium',
        summaryTone: 'neutral',
        summaryLanguage: 'English',
        summaryLength: 'medium',
        summaryDepth: 'detailed',
        summaryPrompt: '',
        askLibraryReportLength: 'medium',
        askLibraryReportDepth: 'detailed',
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
        // Email settings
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
        // Reading Personality defaults
        readingPersonality: 'conversational-curator',
        autoSwitchEnabled: false,
        autoSwitchTrigger: 'manual',
        personalitySchedule: {
            enabled: false,
            morning: 'daily-brief',
            afternoon: 'conversational-curator',
            evening: 'deep-diver',
            night: 'focused-minimalist'
        }
    });
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [isNewsreelGenerating, setIsNewsreelGenerating] = useState(false);
    const [isNewsreelReady, setIsNewsreelReady] = useState(false);
    const [newsreelProgress, setNewsreelProgress] = useState('');
    const [showWelcomeTour, setShowWelcomeTour] = useState(false);
    const [showAskLibrary, setShowAskLibrary] = useState(false);
    // Mobile view state: 'feeds' | 'articles' | 'article'
    const [mobileView, setMobileView] = useState<'feeds' | 'articles' | 'article'>('feeds');
    // Ref to hold the openSettings function from Toolbar
    const openSettingsRef = useRef<(() => void) | null>(null);

    const openAskLibrary = useCallback(() => {
        setShowAskLibrary(true);
        setShowNewsreel(false);
        setShowDailyNewsreel(false);
        setMobileView('article');
    }, []);

    // Global keyboard shortcut for Ask My Library (Cmd/Ctrl + Shift + K)
    useEffect(() => {
        const handleGlobalKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'K' || e.key === 'k')) {
                e.preventDefault();
                setShowAskLibrary(prev => {
                    if (prev) return false;
                    setShowNewsreel(false);
                    setShowDailyNewsreel(false);
                    setMobileView('article');
                    return true;
                });
            }
        };
        window.addEventListener('keydown', handleGlobalKeyDown);
        return () => window.removeEventListener('keydown', handleGlobalKeyDown);
    }, []);

    // Ref to track latest articles state for async callbacks (prevents stale closure issues)
    const articlesRef = useRef<Article[]>(articles);
    useEffect(() => {
        articlesRef.current = articles;
    }, [articles]);

    // Newsreel background generation state
    const [newsreelStatus, setNewsreelStatus] = useState<{
        isGenerating: boolean;
        progress: string;
        error: string | null;
    }>({ isGenerating: false, progress: '', error: null });
    const [newsreelToast, setNewsreelToast] = useState<string | null>(null);
    const toastFeedIdRef = useRef<string | null>(null);

    // Subscribe to newsreel service updates
    useEffect(() => {
        const unsubscribe = subscribeToNewsreel((state, scopeFeedId, scopeFeedTitle) => {
            if (!scopeFeedId) {
                setNewsreelStatus({
                    isGenerating: state.isGenerating,
                    progress: state.progress,
                    error: state.error
                });
            }

            // Show toast notifications
            if (state.isGenerating && state.progress) {
                toastFeedIdRef.current = scopeFeedId;
                setNewsreelToast(`📰 ${state.progress}`);
            } else if (!state.isGenerating && state.summary) {
                toastFeedIdRef.current = scopeFeedId;
                const label = scopeFeedTitle ? `${scopeFeedTitle} Newsreel` : 'Newsreel';
                setNewsreelToast(`✅ ${label} ready! Click to view.`);
                // Auto-hide success toast after 5 seconds
                setTimeout(() => setNewsreelToast(null), 5000);
            } else if (state.error) {
                toastFeedIdRef.current = scopeFeedId;
                setNewsreelToast(`❌ Newsreel failed: ${state.error}`);
                setTimeout(() => setNewsreelToast(null), 5000);
            }
        });
        return unsubscribe;
    }, []);

    // Load data from storage on mount

    const readStateRef = useRef<Map<string, ReadStateEntry>>(new Map());
    const isDataLoadedRef = useRef(false);
    const [isDataLoaded, setIsDataLoaded] = useState(false);

    const mergeReadStatesIntoRef = useCallback((entries: ReadStateEntry[]) => {
        for (const entry of entries) {
            readStateRef.current.set(entry.key, entry);
        }
    }, []);

    // Load data from storage (IndexedDB primary storage with one-time non-destructive v4 migration)
    const reloadData = useCallback(async () => {
        try {
            console.log('Reloading all data from storage...');
            const asyncData = await storage.loadAllDataAsync();

            readStateRef.current = asyncData.readStateMap || new Map();
            setFeeds(asyncData.feeds);
            setArticles(asyncData.articles);

            // Merge saved settings with defaults and harmonize language settings
            const s: Partial<AppSettings> = asyncData.settings || {};
            const harmonizedLang = getLanguageConfig(
                s.podcastLanguage || s.summaryLanguage || s.readAloudLanguage || 'English'
            );
            setSettings(prev => ({
                ...prev, // Keep initial state defaults
                ...s,    // Override with saved
                // Ensure critical fields are valid
                theme: s.theme || 'dark',
                font: s.font || 'system-ui',
                fontSize: s.fontSize || 'medium',
                retentionPeriod: s.retentionPeriod ?? 30,
                summaryLanguage: harmonizedLang.name,
                podcastLanguage: harmonizedLang.name,
                readAloudLanguage: harmonizedLang.code,
                askLibraryReportLength: s.askLibraryReportLength ?? 'medium',
                askLibraryReportDepth: s.askLibraryReportDepth ?? 'detailed',
                podcastStyle: s.podcastStyle ?? 'summary',
                podcastLength: s.podcastLength ?? 'medium',
                podcastTone: s.podcastTone ?? 'neutral',
                podcastCustomPrompt: s.podcastCustomPrompt ?? '',
            }));

            isDataLoadedRef.current = true;
            setIsDataLoaded(true);
        } catch (e) {
            console.error("Failed to load data:", e);
            isDataLoadedRef.current = true;
            setIsDataLoaded(true);
        }
    }, []);

    // Initial load
    useEffect(() => {
        reloadData();

        // Check if this is the first time the app is opened
        const hasSeenWelcome = localStorage.getItem('hasSeenWelcome');
        if (!hasSeenWelcome) {
            setShowWelcomeTour(true);
        }
    }, [reloadData]);

    // Fix icons for existing feeds (Migration to Google Favicon Service)
    useEffect(() => {
        if (feeds.length === 0) return;

        let changed = false;
        const updatedFeeds = feeds.map(feed => {
            // Only set fallback if icon is completely missing
            if (!feed.icon) {
                try {
                    const url = new URL(feed.url);
                    const newIcon = `https://www.google.com/s2/favicons?domain=${url.hostname}&sz=64`;
                    changed = true;
                    return { ...feed, icon: newIcon };
                } catch (e) {
                    // Invalid URL, ignore
                }
            }
            return feed;
        });

        if (changed) {
            console.log('Adding fallback icons for feeds without icons...');
            setFeeds(updatedFeeds);
            storage.saveFeeds(updatedFeeds);
        }
    }, [feeds]);

    // Update App Badge (Unread Count)
    useEffect(() => {
        const updateBadge = async () => {
            if (!Capacitor.isNativePlatform()) return;

            try {
                const unreadCount = articles.filter(a => !a.isRead).length;

                // Check and request permissions if needed
                const permissions = await Badge.checkPermissions();
                if (permissions.display !== 'granted') {
                    const requested = await Badge.requestPermissions();
                    if (requested.display !== 'granted') return;
                }

                if (unreadCount > 0) {
                    await Badge.set({ count: unreadCount });
                } else {
                    await Badge.clear();
                }
            } catch (error) {
                console.warn('Badge update failed:', error);
            }
        };

        updateBadge();
    }, [articles]);

    // Handle Android back button
    useEffect(() => {
        let backButtonListener: any;

        const setupBackButton = async () => {
            try {
                const { App } = await import('@capacitor/app');
                backButtonListener = await App.addListener('backButton', () => {
                    if (mobileView === 'article') {
                        // Go back to articles view
                        setSelectedArticle(null);
                        setMobileView('articles');
                    } else if (mobileView === 'articles') {
                        // Go back to feeds view
                        setMobileView('feeds');
                    } else {
                        // On feeds view, exit app
                        App.exitApp();
                    }
                });
            } catch (error) {
                // Not on mobile, ignore
            }
        };

        setupBackButton();

        return () => {
            if (backButtonListener) {
                backButtonListener.remove();
            }
        };
    }, [mobileView]);

    // Disabled automatic cleanup of read articles – user now retains all read items.
    // Previously, a useEffect removed read articles older than the retention period.
    // This behavior has been removed to keep read articles indefinitely.


    // Detect platform and apply appropriate class for platform-specific CSS
    useEffect(() => {
        const ipcRenderer = (window as any).ipcRenderer;

        if (ipcRenderer) {
            // In Electron, we can get the actual platform from process.platform
            // The preload script should expose this, but we can also detect via navigator
            const userAgent = navigator.userAgent.toLowerCase();
            if (userAgent.includes('mac os x') || userAgent.includes('macintosh')) {
                document.documentElement.classList.add('platform-darwin');
            } else if (userAgent.includes('linux')) {
                document.documentElement.classList.add('platform-linux');
            } else if (userAgent.includes('windows')) {
                document.documentElement.classList.add('platform-win32');
            }
        } else {
            // Web browser - detect from navigator
            const userAgent = navigator.userAgent.toLowerCase();
            if (userAgent.includes('mac os x')) {
                document.documentElement.classList.add('platform-darwin');
            }
        }
    }, []);

    // Apply font and font size settings
    useEffect(() => {
        applyFontSettings(settings.font, settings.fontSize);
    }, [settings.font, settings.fontSize]);

    // Apply theme settings + update native bars
    useEffect(() => {
        console.log('Theme useEffect triggered. Current theme setting:', settings.theme);

        // Determine the actual theme to apply
        let actualTheme = settings.theme;

        if (settings.theme === 'system') {
            const ipcRenderer = (window as any).ipcRenderer;

            if (ipcRenderer) {
                // Use Electron's nativeTheme API
                console.log('Using Electron nativeTheme API');

                // Get initial theme
                ipcRenderer.invoke('get-system-theme').then((theme: string) => {
                    console.log('Initial system theme:', theme);
                    document.documentElement.setAttribute('data-theme', theme);
                    updateNativeBarsForTheme(theme);
                }).catch((err: any) => console.error('Failed to get system theme:', err));

                // Listen for system theme changes
                const handleSystemThemeChange = (_event: any, theme: string) => {
                    console.log('System theme changed:', theme);
                    document.documentElement.setAttribute('data-theme', theme);
                    updateNativeBarsForTheme(theme);
                };

                ipcRenderer.on('system-theme-changed', handleSystemThemeChange);

                // Cleanup
                return () => {
                    ipcRenderer.removeListener('system-theme-changed', handleSystemThemeChange);
                };
            } else {
                // Fallback to CSS media query
                console.log('Using CSS media query fallback');
                const darkModeQuery = window.matchMedia('(prefers-color-scheme: dark)');
                actualTheme = darkModeQuery.matches ? 'dark' : 'light';

                console.log('  - Dark mode?', darkModeQuery.matches, '→', actualTheme);

                const handleThemeChange = (e: MediaQueryListEvent) => {
                    const newTheme = e.matches ? 'dark' : 'light';
                    console.log('CSS theme changed:', newTheme);
                    document.documentElement.setAttribute('data-theme', newTheme);
                    updateNativeBarsForTheme(newTheme);
                };

                darkModeQuery.addEventListener('change', handleThemeChange);

                return () => {
                    darkModeQuery.removeEventListener('change', handleThemeChange);
                };
            }
        }

        console.log('Setting theme to:', actualTheme);
        document.documentElement.setAttribute('data-theme', actualTheme);
        updateNativeBarsForTheme(actualTheme);

    }, [settings.theme]);

    // Helper function to update native status/navigation bars
    async function updateNativeBarsForTheme(theme: string) {
        if (!Capacitor.isNativePlatform()) return;

        console.log(`[NativeBars] updateNativeBarsForTheme called with: ${theme}`);

        try {
            // Determine if theme is dark (light and sepia are light themes)
            const isDark = !['light', 'sepia'].includes(theme);

            // Map theme to solid background color matching the app's actual header/sidebar
            const themeColors: Record<string, string> = {
                'dark': '#2c2c2e',
                'light': '#f2f2f7',
                'sepia': '#e8dcc0',
                'black': '#0c0c0c',
                'nord': '#3b4252',
                'solarized-dark': '#073642',
                'dracula': '#44475a',
                'gruvbox': '#3c3836',
                'tokyo-night': '#24283b',
                'sorcerer': '#2a1040'
            };

            const bgColor = themeColors[theme] || (isDark ? '#2c2c2e' : '#f2f2f7');
            console.log(`[NativeBars] Theme: ${theme}, bgColor: ${bgColor}, isDark: ${isDark}`);

            // Status Bar Style (text/icon color)
            // Style.Dark = dark icons/text (for LIGHT backgrounds)
            // Style.Light = light icons/text (for DARK backgrounds)
            try {
                const style = isDark ? Style.Light : Style.Dark;
                console.log(`[NativeBars] Setting StatusBar style to: ${isDark ? 'Light' : 'Dark'}`);
                await StatusBar.setStyle({ style });
            } catch (e) {
                console.error('[NativeBars] StatusBar.setStyle error:', e);
            }

            if (Capacitor.getPlatform() === 'android') {
                // Status Bar Background
                try {
                    console.log(`[NativeBars] Setting StatusBar to edge-to-edge`);
                    await StatusBar.setOverlaysWebView({ overlay: true });
                    // Transparent background so app content shows through
                    await StatusBar.setBackgroundColor({ color: '#00000000' });
                    console.log('[NativeBars] StatusBar configured successfully');
                } catch (e) {
                    console.error('[NativeBars] StatusBar configuration error:', e);
                }

                // Navigation Bar (bottom bar)
                try {
                    console.log(`[NativeBars] Setting NavigationBar to: ${bgColor}`);
                    await NavigationBar.setColor({
                        color: bgColor,
                        darkButtons: !isDark
                    });
                    console.log('[NativeBars] NavigationBar set successfully');
                } catch (e) {
                    console.error('[NativeBars] NavigationBar error:', e);
                }
            }
        } catch (error) {
            console.error('[NativeBars] Global error:', error);
        }
    }





    // Auto-refresh logic (interval-based)
    useEffect(() => {
        if (settings.autoRefreshInterval > 0 && isDataLoaded) {
            const intervalMs = settings.autoRefreshInterval * 60 * 1000;
            const intervalId = setInterval(() => {
                handleRefresh();
            }, intervalMs);

            return () => clearInterval(intervalId);
        }
    }, [settings.autoRefreshInterval, isDataLoaded, feeds]);

    // Auto-refresh on app launch (gated on IndexedDB hydration)
    const hasRefreshedOnLaunch = useRef(false);
    useEffect(() => {
        if (isDataLoaded && feeds.length > 0 && !hasRefreshedOnLaunch.current) {
            hasRefreshedOnLaunch.current = true;
            // Small delay to let the UI settle first
            setTimeout(() => {
                console.log('Auto-refreshing feeds on app launch...');
                handleRefresh();
            }, 1000);
        }
    }, [isDataLoaded, feeds.length]);

    // Data Integrity Check: Duplicate Feed IDs
    useEffect(() => {
        if (feeds.length === 0) return;
        const seenIds = new Set<string>();
        let hasDuplicates = false;
        const newFeeds = [...feeds];

        for (let i = 0; i < newFeeds.length; i++) {
            if (seenIds.has(newFeeds[i].id)) {
                console.warn(`Found duplicate feed ID: ${newFeeds[i].id}. Regenerating...`);
                newFeeds[i] = { ...newFeeds[i], id: crypto.randomUUID() };
                hasDuplicates = true;
            } else {
                seenIds.add(newFeeds[i].id);
            }
        }

        if (hasDuplicates) {
            setFeeds(newFeeds);
            storage.saveFeeds(newFeeds);
        }
    }, [feeds]);

    // Newsreel Status Monitoring (global toolbar status)
    useEffect(() => {
        const updateStatus = (state: any, scopeFeedId?: string | null) => {
            if (scopeFeedId) return;
            console.log('📰 Newsreel state update:', { isGenerating: state.isGenerating, hasSummary: !!state.summary, progress: state.progress, generatedAt: state.generatedAt });

            setIsNewsreelGenerating(state.isGenerating);
            setNewsreelProgress(state.progress || '');

            // Summary is ready if it exists and is not currently generating
            if (!state.isGenerating && state.summary) {
                console.log('✅ Newsreel is READY');
                setIsNewsreelReady(true);
            } else {
                setIsNewsreelReady(false);
            }
        };

        const unsubscribe = subscribeToNewsreel(updateStatus);
        updateStatus(getNewsreelState(null), null);

        return unsubscribe;
    }, []);

    // Email Scheduler (Electron only)
    useEffect(() => {
        const ipcRenderer = (window as any).ipcRenderer;
        if (!ipcRenderer) return;

        // Update schedule when settings change
        ipcRenderer.send('update-email-schedule', settings.emailEnabled, settings.emailSendTime);

        // Listen for trigger
        const handleTriggerEmail = async () => {
            console.log('Triggering daily email...');
            // Filter articles based on time horizon
            const timeHorizonHours = settings.emailTimeHorizon || 12;
            const cutoffTime = new Date(Date.now() - timeHorizonHours * 60 * 60 * 1000);

            const recentArticles = articles.filter(a => {
                const pubDate = a.pubDate ? new Date(a.pubDate) : new Date();
                return pubDate >= cutoffTime;
            });

            if (recentArticles.length === 0) {
                console.log('No recent articles to send.');
                return;
            }

            const emailSettings = {
                enabled: settings.emailEnabled,
                smtpHost: settings.emailSmtpHost,
                smtpPort: settings.emailSmtpPort,
                smtpSecure: settings.emailSmtpSecure,
                smtpUser: settings.emailSmtpUser,
                smtpPassword: settings.emailSmtpPassword,
                fromEmail: settings.emailFrom,
                toEmail: settings.emailTo,
                sendTime: settings.emailSendTime,
                timeHorizon: settings.emailTimeHorizon
            };

            try {
                await ipcRenderer.invoke('send-daily-email', {
                    articles: recentArticles,
                    emailSettings,
                    appSettings: settings
                });
                console.log('Daily email sent successfully.');
            } catch (error) {
                console.error('Failed to send daily email:', error);
            }
        };

        ipcRenderer.on('trigger-daily-email', handleTriggerEmail);

        return () => {
            ipcRenderer.removeListener('trigger-daily-email', handleTriggerEmail);
        };
    }, [settings.emailEnabled, settings.emailSendTime, settings.emailTimeHorizon, articles, settings]);

    const refreshAbortController = useRef<AbortController | null>(null);

    const fetchFeedOrWebSource = useCallback(async (feed: Feed): Promise<{ feedArticles: Article[]; updatedFeed: Feed }> => {
        if (feed.type === 'web') {
            const ipcRenderer = (window as any).ipcRenderer;
            if (!ipcRenderer) {
                console.warn('Web Source scraping requires Electron backend.');
                return { feedArticles: [], updatedFeed: { ...feed, lastFetched: new Date() } };
            }
            const result = await ipcRenderer.invoke('fetch-web-source', feed.url, {
                useBrowserSession: feed.useBrowserSession,
                cookieSession: feed.cookieSession,
            });
            if (!result.success || !result.data || !result.data.items) {
                throw new Error(result.error || 'Failed to fetch Web Source');
            }
            const feedArticles: Article[] = result.data.items.map((item: any) => ({
                id: `${feed.id}-${item.id}`,
                feedId: feed.id,
                feedTitle: result.data.siteTitle || feed.title,
                title: item.title,
                link: item.link,
                contentSnippet: item.contentSnippet,
                pubDate: item.pubDate ? new Date(item.pubDate) : new Date(),
                creator: item.creator,
                categories: item.categories || [],
                isRead: false,
                isWebSource: true,
            }));
            const nextIcon = result.data.faviconUrl && result.data.faviconUrl !== feed.icon
                ? result.data.faviconUrl
                : feed.icon;
            return {
                feedArticles,
                updatedFeed: { ...feed, icon: nextIcon, lastFetched: new Date() },
            };
        }

        const conditionalResult = await fetchFeedConditional(feed);
        return {
            feedArticles: conditionalResult.articles,
            updatedFeed: {
                ...feed,
                etag: conditionalResult.etag ?? feed.etag,
                lastModified: conditionalResult.lastModified ?? feed.lastModified,
                lastFetched: new Date(),
            },
        };
    }, []);

    const commitFetchedBatch = useCallback(async (fetchedArticles: Article[], updatedFeeds: Feed[]) => {
        const storedArticles = await storage.getArticlesAsync();
        const feedsById = new Map(updatedFeeds.map(f => [f.id, f]));
        const reconciled = reconcileFetchedArticles({
            fetchedArticles,
            existingArticles: storedArticles,
            readStateMap: readStateRef.current,
            feedsById,
            retentionDays: settings.retentionPeriod,
        });

        mergeReadStatesIntoRef(reconciled.newReadStates);

        // Sort descending by pubDate
        reconciled.finalArticles.sort((a, b) => {
            const dateA = a.pubDate ? new Date(a.pubDate).getTime() : 0;
            const dateB = b.pubDate ? new Date(b.pubDate).getTime() : 0;
            return dateB - dateA;
        });

        setArticles(reconciled.finalArticles);
        setFeeds(updatedFeeds);

        await storage.commitRefresh({
            upsertedArticles: reconciled.finalArticles,
            newBodies: reconciled.newOrUpdatedBodies,
            updatedFeeds,
            deletedIds: reconciled.deletedArticleIds,
            newReadStates: reconciled.newReadStates,
        });

        return reconciled;
    }, [settings.retentionPeriod, mergeReadStatesIntoRef]);

    const handleRefresh = useCallback(async () => {
        if (!isDataLoadedRef.current || feeds.length === 0) return;

        // If already refreshing, abort the current operation
        if (isRefreshing) {
            console.log('Cancelling refresh...');
            refreshAbortController.current?.abort();
            return;
        }

        console.log('=== REFRESH STARTED ===');
        setIsRefreshing(true);

        refreshAbortController.current = new AbortController();
        const signal = refreshAbortController.current.signal;

        const feedsSnapshot = [...feeds];
        const updatedFeeds = [...feedsSnapshot];
        const fetchedArticles: Article[] = [];

        await runWithConcurrency(feedsSnapshot, 6, signal, async (feed, index) => {
            if (signal.aborted) return;
            try {
                const { feedArticles, updatedFeed } = await fetchFeedOrWebSource(feed);
                if (signal.aborted) return;
                updatedFeeds[index] = updatedFeed;
                fetchedArticles.push(...feedArticles);
                FeedHealthService.recordSuccess(feed.id, feedArticles.length);
            } catch (error: any) {
                console.error(`Failed to refresh feed: ${feed.title}`, error);
                FeedHealthService.recordError(feed.id, error?.message || 'Failed to fetch');
            }
        });

        if (signal.aborted) {
            setIsRefreshing(false);
            return;
        }

        const reconciled = await commitFetchedBatch(fetchedArticles, updatedFeeds);

        if (reconciled.newlyDiscoveredArticles.length > 0) {
            NotificationService.send({
                title: 'New Articles',
                body: `You have ${reconciled.newlyDiscoveredArticles.length} new article${reconciled.newlyDiscoveredArticles.length > 1 ? 's' : ''}.`
            });
            KeywordAlertService.checkArticles(reconciled.newlyDiscoveredArticles);
        }

        setIsRefreshing(false);
        console.log('=== REFRESH COMPLETED ===', {
            total: reconciled.finalArticles.length,
            newCount: reconciled.newlyDiscoveredArticles.length,
        });
    }, [feeds, isRefreshing, fetchFeedOrWebSource, commitFetchedBatch]);

    const handleRefreshSingleFeed = useCallback(async (feedId: string) => {
        if (!isDataLoadedRef.current || isRefreshing) return;

        const feed = feeds.find(f => f.id === feedId);
        if (!feed) return;

        setIsRefreshing(true);
        try {
            const { feedArticles, updatedFeed } = await fetchFeedOrWebSource(feed);
            const updatedFeeds = feeds.map(f => f.id === feedId ? updatedFeed : f);
            await commitFetchedBatch(feedArticles, updatedFeeds);
            FeedHealthService.recordSuccess(feedId, feedArticles.length);
        } catch (error: any) {
            console.error(`Failed to refresh feed: ${feed.title}`, error);
            FeedHealthService.recordError(feedId, error?.message || 'Failed to refresh feed');
            alert(`Failed to refresh "${feed.title}". Please try again.`);
        } finally {
            setIsRefreshing(false);
        }
    }, [feeds, isRefreshing, fetchFeedOrWebSource, commitFetchedBatch]);

    const handleAddFeed = async (url: string) => {
        // Check for duplicates
        if (feeds.some(f => f.url.trim().toLowerCase() === url.trim().toLowerCase())) {
            alert('This feed is already in your list.');
            throw new Error('Duplicate feed');
        }

        try {
            const newFeedId = crypto.randomUUID();
            // Use rssService to fetch and validate feed details
            const { title, articles: feedArticles, resolvedUrl } = await fetchFeedDetails(url, newFeedId);
            const finalUrl = resolvedUrl || url;

            if (feeds.some(f => f.url.trim().toLowerCase() === finalUrl.trim().toLowerCase())) {
                alert('This feed is already in your list.');
                throw new Error('Duplicate feed');
            }

            let iconUrl: string | undefined;
            try {
                iconUrl = await fetchFeedIcon(new URL(url).origin);
            } catch {
                iconUrl = await fetchFeedIcon(finalUrl);
            }

            const newFeed: Feed = {
                id: newFeedId,
                title: title || 'Untitled Feed',
                url: finalUrl,
                type: 'rss',
                icon: iconUrl,
                lastFetched: new Date()
            };

            await commitFetchedBatch(feedArticles, [...feeds, newFeed]);
            return; // Success
        } catch (error: any) {
            console.error('Error adding feed:', error);
            
            if (error.message === 'NO_RSS_FOUND') {
                if (Capacitor.isNativePlatform()) {
                    alert("No RSS feed found. Track this page as a Web Source? \n\n// TODO: Android web source scraping requires a backend proxy.");
                    throw new Error('Web Source not supported on Android yet');
                }
                
                if (confirm("No RSS feed found. Track this page as a Web Source?")) {
                    const ipcRenderer = (window as any).ipcRenderer;
                    if (ipcRenderer) {
                        try {
                            const result = await ipcRenderer.invoke('fetch-web-source', url);
                            if (result.success && result.data) {
                                const newFeedId = crypto.randomUUID();
                                const newFeed: Feed = {
                                    id: newFeedId,
                                    title: result.data.siteTitle || 'Web Source',
                                    url,
                                    type: 'web',
                                    icon: result.data.faviconUrl || await fetchFeedIcon(url),
                                    lastFetched: new Date()
                                };
                                
                                const feedArticles = result.data.items.map((item: any) => ({
                                    id: `${newFeedId}-${item.id}`,
                                    feedId: newFeedId,
                                    feedTitle: newFeed.title,
                                    title: item.title,
                                    link: item.link,
                                    contentSnippet: item.contentSnippet,
                                    pubDate: item.pubDate ? new Date(item.pubDate) : new Date(),
                                    creator: item.creator,
                                    categories: item.categories || [],
                                    isRead: false,
                                    isWebSource: true
                                }));

                                await commitFetchedBatch(feedArticles, [...feeds, newFeed]);
                                return;
                            } else {
                                alert(`Failed to extract anything from the page as a Web Source. Error: ${result.error}`);
                            }
                        } catch (e) {
                            alert("Failed to track Web Source.");
                        }
                    }
                }
            } else {
                alert(`Failed to add feed. ${error.message}`);
            }
            throw error; // Re-throw for caller to handle
        }
    };


    const handleRemoveFeed = (feedId: string) => {
        const updatedFeeds = feeds.filter(f => f.id !== feedId);
        const currentArticles = articlesRef.current;
        const remainingFeedIds = new Set(updatedFeeds.map(f => f.id));

        // Preserve explicitly saved articles even when their feed is removed
        const deletedIds = currentArticles
            .filter(a => !remainingFeedIds.has(a.feedId) && !a.isSaved)
            .map(a => a.id);
        const updatedArticles = currentArticles.filter(a => remainingFeedIds.has(a.feedId) || a.isSaved);

        setFeeds(updatedFeeds);
        setArticles(updatedArticles);
        storage.removeFeed(feedId, updatedArticles, deletedIds, updatedFeeds);

        if (selectedFeedId === feedId) {
            setSelectedFeedId(null);
            setSelectedArticle(null);
        }
    };

    const handleRenameFeed = (feedId: string, newTitle: string) => {
        const updatedFeeds = feeds.map(f =>
            f.id === feedId ? { ...f, title: newTitle } : f
        );
        setFeeds(updatedFeeds);
        storage.saveFeeds(updatedFeeds);
    };

    const handleUpdateFeed = (feedId: string, updates: Partial<Feed>) => {
        const updatedFeeds = feeds.map(f =>
            f.id === feedId ? { ...f, ...updates } : f
        );
        setFeeds(updatedFeeds);
        storage.saveFeeds(updatedFeeds);
    };

    const handleSelectFeed = (feedId: string | null) => {
        setSelectedFeedId(feedId);
        setSelectedArticle(null);
        setSelectedArticleIds(new Set());
        setShowNewsreel(false);
        // On mobile, switch to articles view when a feed is selected
        setMobileView('articles');
    };

    const handleSettingsChange = (newSettings: AppSettings) => {
        setSettings(newSettings);
        storage.saveSettings(newSettings);
    };

    // Personality auto-switching
    usePersonalityAutoSwitch(settings, handleSettingsChange);

    const handleSelectArticle = (article: Article, isMultiSelect: boolean = false) => {
        if (isMultiSelect) {
            // Multi-select mode
            const newSelection = new Set(selectedArticleIds);
            if (newSelection.has(article.id)) {
                newSelection.delete(article.id);
            } else {
                newSelection.add(article.id);
            }
            setSelectedArticleIds(newSelection);

            // If no articles selected, clear single selection
            if (newSelection.size === 0) {
                setSelectedArticle(null);
            }
        } else {
            // Single select mode
            setSelectedArticle(article);
            setSelectedArticleIds(new Set()); // Clear multi-selection
            setShowNewsreel(false); // Close newsreel when selecting single article
            setShowDailyNewsreel(false); // Close daily newsreel when selecting single article
            setShowAskLibrary(false); // Close embedded Ask AI when selecting single article
            // On mobile, switch to article view
            setMobileView('article');

            // Mark as read
            if (!article.isRead) {
                // Use articlesRef.current to get the LATEST articles, avoiding stale closure issues
                const currentArticles = articlesRef.current;
                const target = currentArticles.find(a => a.id === article.id) || article;
                const updatedArticles = currentArticles.map(a =>
                    a.id === article.id ? { ...a, isRead: true } : a
                );
                setArticles(updatedArticles);
                storage.markArticleRead({ ...target, isRead: true }, true, false).then(mergeReadStatesIntoRef);
            }
        }
    };

    const handleOpenNewsreel = () => {
        if (selectedArticleIds.size > 0) {
            setShowAskLibrary(false);
            setShowNewsreel(true);
            setSelectedArticle(null); // Clear single article view
        }
    };

    const handleDeleteArticle = (articleId: string) => {
        if (confirm('Are you sure you want to delete this article?')) {
            const currentArticles = articlesRef.current;
            const target = currentArticles.find(a => a.id === articleId);
            const updatedArticles = currentArticles.filter(a => a.id !== articleId);
            setArticles(updatedArticles);
            if (target) {
                storage.deleteArticle(target).then(mergeReadStatesIntoRef);
            }

            if (selectedArticle?.id === articleId) {
                setSelectedArticle(null);
            }
            if (selectedArticleIds.has(articleId)) {
                const newSelection = new Set(selectedArticleIds);
                newSelection.delete(articleId);
                setSelectedArticleIds(newSelection);
            }
        }
    };

    const handleToggleRead = (articleId: string) => {
        // Use articlesRef.current to get the LATEST articles, avoiding stale closure issues
        const currentArticles = articlesRef.current;
        const target = currentArticles.find(a => a.id === articleId);
        if (!target) return;
        const nextIsRead = !target.isRead;
        const updatedArticles = currentArticles.map(a =>
            a.id === articleId ? { ...a, isRead: nextIsRead } : a
        );
        setArticles(updatedArticles);
        if (selectedArticle?.id === articleId) {
            setSelectedArticle(prev => (prev && prev.id === articleId ? { ...prev, isRead: nextIsRead } : prev));
        }
        storage.markArticleRead({ ...target, isRead: nextIsRead }, nextIsRead, true).then(mergeReadStatesIntoRef);
    };

    const handleToggleSaved = (articleId: string) => {
        // Use articlesRef.current to get the LATEST articles, avoiding stale closure issues
        const currentArticles = articlesRef.current;
        const target = currentArticles.find(a => a.id === articleId);
        if (!target) return;
        const nextIsSaved = !target.isSaved;
        const updatedArticles = currentArticles.map(a =>
            a.id === articleId ? { ...a, isSaved: nextIsSaved } : a
        );
        setArticles(updatedArticles);
        if (selectedArticle?.id === articleId) {
            setSelectedArticle(prev => (prev && prev.id === articleId ? { ...prev, isSaved: nextIsSaved } : prev));
        }
        storage.toggleArticleSaved({ ...target, isSaved: nextIsSaved }, nextIsSaved).then(mergeReadStatesIntoRef);
    };

    const handleClearAllData = async () => {
        await storage.clearAllDataAsync();
        window.location.reload();
    };

    const [searchQuery, setSearchQuery] = useState('');
    const deferredSearchQuery = useDeferredValue(searchQuery);

    // Force clear selection when feed changes to prevent stuck articles
    useEffect(() => {
        setSelectedArticle(null);
        setSelectedArticleIds(new Set());
        setShowNewsreel(false);
    }, [selectedFeedId]);

    const filteredArticles = useMemo(() => {
        let filtered = articles;

        // Search query filtering - prioritize this to show results across all feeds
        if (deferredSearchQuery.trim()) {
            const query = deferredSearchQuery.toLowerCase();
            filtered = filtered.filter(a =>
                a.title.toLowerCase().includes(query) ||
                a.contentSnippet?.toLowerCase().includes(query) ||
                a.creator?.toLowerCase().includes(query)
            );

            // When searching, still respect special views (read/saved)
            if (selectedFeedId === 'read') {
                filtered = filtered.filter(a => a.isRead);
            } else if (selectedFeedId === 'saved') {
                filtered = filtered.filter(a => a.isSaved);
            }
            // But ignore regular feed selection when searching - show all matching articles
        } else {
            // No search query - use normal feed filtering
            if (selectedFeedId === 'read') {
                // Show only read articles in the "Read Articles" view
                filtered = filtered.filter(a => a.isRead);
            } else if (selectedFeedId === 'saved') {
                // Show only saved articles in the "Saved Articles" view
                filtered = filtered.filter(a => a.isSaved);
            } else {
                // Show all articles (including read) in normal views
                if (selectedFeedId) {
                    filtered = filtered.filter(a => a.feedId === selectedFeedId);
                }
            }
        }

        return filtered;
    }, [articles, selectedFeedId, deferredSearchQuery]);

    const [sidebarWidth, setSidebarWidth] = useState(250);
    const [articleListWidth, setArticleListWidth] = useState(350);
    const [isResizingSidebar, setIsResizingSidebar] = useState(false);
    const [isResizingArticleList, setIsResizingArticleList] = useState(false);

    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            if (isResizingSidebar) {
                const newWidth = Math.max(200, Math.min(400, e.clientX));
                setSidebarWidth(newWidth);
            }
            if (isResizingArticleList) {
                // Calculate width based on sidebar width
                const newWidth = Math.max(300, Math.min(600, e.clientX - sidebarWidth));
                setArticleListWidth(newWidth);
            }
        };

        const handleMouseUp = () => {
            setIsResizingSidebar(false);
            setIsResizingArticleList(false);
            document.body.style.cursor = 'default';
        };

        if (isResizingSidebar || isResizingArticleList) {
            document.addEventListener('mousemove', handleMouseMove);
            document.addEventListener('mouseup', handleMouseUp);
            document.body.style.cursor = 'col-resize';
        }

        return () => {
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
            document.body.style.cursor = 'default';
        };
    }, [isResizingSidebar, isResizingArticleList, sidebarWidth]);

    const handleImportOPML = async (file: File) => {
        try {
            const urls = await parseOpml(file);
            if (urls.length === 0) {
                alert('No feed URLs found in the OPML file.');
                return;
            }

            setIsRefreshing(true); // Show loading state

            const newFeeds: Feed[] = [];
            const newArticles: Article[] = [];
            let addedCount = 0;

            // Get current feeds from state to check for duplicates
            // We use a Set of URLs for faster lookup
            const existingUrls = new Set(feeds.map(f => f.url));

            for (const url of urls) {
                if (existingUrls.has(url)) continue;

                try {
                    // Create temp feed ID
                    const tempId = crypto.randomUUID();

                    // Fetch feed content using unified service (supports XML and JSON)
                    const { title, articles: fetchedArticles } = await fetchFeedDetails(url, tempId);

                    const newFeed: Feed = {
                        id: tempId,
                        url: url,
                        title: title || url,
                        lastFetched: new Date()
                    };

                    // Try to fetch icon in background
                    fetchFeedIcon(url).then(icon => {
                        if (icon) {
                            setFeeds(current =>
                                current.map(f => f.id === tempId ? { ...f, icon } : f)
                            );
                        }
                    });

                    newFeeds.push(newFeed);
                    newArticles.push(...fetchedArticles);
                    addedCount++;

                } catch (error) {
                    console.error(`Failed to import feed ${url}:`, error);
                }
            }

            if (addedCount > 0) {
                const updatedFeeds = [...feeds, ...newFeeds];
                await commitFetchedBatch(newArticles, updatedFeeds);
                alert(`Successfully imported ${addedCount} feeds.`);
            } else {
                alert('No new feeds were imported (they might already exist or failed to load).');
            }

            setIsRefreshing(false);
        } catch (error) {
            console.error('Import failed:', error);
            alert('Failed to parse OPML file.');
            setIsRefreshing(false);
        }
    };

    const getDailyNewsreelArticles = useCallback((targetFeedId: string | null): Article[] => {
        const textArticles = articles.filter(a => {
            if (a.mediaType === 'audio' || a.mediaType === 'video') return false;
            if (targetFeedId && a.feedId !== targetFeedId) return false;
            return true;
        });

        const recentArticles = textArticles.filter(a => {
            if (!a.pubDate) return false;
            const hoursAgo = (Date.now() - new Date(a.pubDate).getTime()) / (1000 * 60 * 60);
            return hoursAgo <= settings.dailyNewsreelTimeHorizon;
        });

        if (recentArticles.length > 0 || !targetFeedId) {
            return recentArticles;
        }

        // Fallback for single-source newsreel if the source hasn't published within the horizon
        return [...textArticles]
            .sort((a, b) => new Date(b.pubDate || 0).getTime() - new Date(a.pubDate || 0).getTime())
            .slice(0, 15);
    }, [articles, settings.dailyNewsreelTimeHorizon]);

    const handleOpenDailyNewsreel = () => {
        setDailyNewsreelFeedId(null);

        if (isNewsreelReady) {
            setShowAskLibrary(false);
            setShowNewsreel(false);
            setMobileView('article');
            setShowDailyNewsreel(true);
            return;
        }

        if (isNewsreelGenerating) {
            alert('Newsreel is currently generating. Please wait.');
            return;
        }

        const dailyArticles = getDailyNewsreelArticles(null);

        generateNewsreelInBackground(dailyArticles, settings, true, false, null);
        alert("Newsreel is being generated in the background. A notification will appear when it's ready.");
    };

    const handleOpenSourceDailyNewsreel = (feedId: string) => {
        const feed = feeds.find(f => f.id === feedId);
        const sourceArticles = getDailyNewsreelArticles(feedId);
        const state = getNewsreelState(feedId);

        if (sourceArticles.length === 0 && !state.summary && !state.isGenerating) {
            alert(`No articles found for "${feed?.title || 'this source'}" to summarize.`);
            return;
        }

        setDailyNewsreelFeedId(feedId);
        setShowAskLibrary(false);
        setShowNewsreel(false);
        setMobileView('article');
        setShowDailyNewsreel(true);
    };

    const handleCloseDailyNewsreel = () => {
        setShowDailyNewsreel(false);
        setMobileView('articles');
    };

    const handleArticleClick = (article: Article) => {
        setShowAskLibrary(false);
        setShowDailyNewsreel(false);
        setShowNewsreel(false);
        setSelectedArticle(article);
    };

    const handleWelcomeTourComplete = (showAgain: boolean) => {
        // If user unchecked "show again", mark as seen. Otherwise, don't set it so it shows next time
        if (!showAgain) {
            localStorage.setItem('hasSeenWelcome', 'true');
        } else {
            localStorage.removeItem('hasSeenWelcome');
        }
        setShowWelcomeTour(false);
    };

    const handleSelectFirstArticleForTour = () => {
        // Select the first article if available
        if (filteredArticles.length > 0 && !selectedArticle) {
            handleSelectArticle(filteredArticles[0], false);
        }
    };
    const handleShowTutorial = () => {
        setShowWelcomeTour(true);
    };

    const handleMarkAllAsRead = () => {
        const now = Date.now();
        const currentArticles = articlesRef.current;
        const newlyReadArticles = currentArticles
            .filter(article => !article.isRead)
            .map(article => ({ ...article, isRead: true }));
        const updatedArticles = currentArticles.map(article => ({
            ...article,
            isRead: true
        }));
        const updatedFeeds = feeds.map(feed => ({
            ...feed,
            markedReadAt: now
        }));

        setArticles(updatedArticles);
        setFeeds(updatedFeeds);
        storage.markAllRead(newlyReadArticles, updatedFeeds).then(mergeReadStatesIntoRef);
    };

    const handleMarkFeedAsRead = (feedId: string) => {
        const now = Date.now();
        const currentArticles = articlesRef.current;
        const feedUpdatedArticles = currentArticles
            .filter(article => article.feedId === feedId)
            .map(article => ({ ...article, isRead: true }));
        const updatedArticles = currentArticles.map(article =>
            article.feedId === feedId ? { ...article, isRead: true } : article
        );
        const updatedFeeds = feeds.map(feed =>
            feed.id === feedId ? { ...feed, markedReadAt: now } : feed
        );
        const targetFeed = updatedFeeds.find(f => f.id === feedId);

        setArticles(updatedArticles);
        setFeeds(updatedFeeds);
        if (targetFeed) {
            storage.markFeedRead(feedUpdatedArticles, targetFeed).then(mergeReadStatesIntoRef);
        }
    };

    return (
        <>
            {/* Modern Layout */}
            {settings.layout === 'modern' ? (
                <>
                    {/* Toolbar rendered off-screen for settings dialog access - portal still works */}
                    <div className="toolbar-container-hidden">
                        <Toolbar
                            onRefresh={handleRefresh}
                            isRefreshing={isRefreshing}
                            settings={settings}
                            onSettingsChange={handleSettingsChange}
                            feeds={feeds}
                            onOpenNewsreel={handleOpenNewsreel}
                            onOpenDailyNewsreel={handleOpenDailyNewsreel}
                            selectedCount={0}
                            onClearAllData={handleClearAllData}
                            onImportOPML={handleImportOPML}
                            articles={articles}
                            onShowTutorial={handleShowTutorial}
                            hideButtons={true}
                            setOpenSettingsRef={(fn) => { openSettingsRef.current = fn; }}
                        />
                    </div>
                    <ModernLayout
                        feeds={feeds}
                        articles={articles}
                        settings={settings}
                        selectedArticle={selectedArticle}
                        onSelectArticle={(article) => handleSelectArticle(article, false)}
                        onClearSelection={() => setSelectedArticle(null)}
                        onRefresh={handleRefresh}
                        onOpenSettings={() => openSettingsRef.current?.()}
                        onOpenDailyNewsreel={handleOpenDailyNewsreel}
                        onOpenSourceDailyNewsreel={handleOpenSourceDailyNewsreel}
                        onMarkAllAsRead={handleMarkAllAsRead}
                        onMarkFeedAsRead={handleMarkFeedAsRead}
                        onToggleSaved={(article) => handleToggleSaved(article.id)}
                        onDeleteArticle={(article) => handleDeleteArticle(article.id)}
                        onAddFeed={handleAddFeed}
                        onRemoveFeed={handleRemoveFeed}
                        onUpdateFeed={handleUpdateFeed}
                        onRefreshFeed={handleRefreshSingleFeed}
                        isRefreshing={isRefreshing}
                        isNewsreelGenerating={isNewsreelGenerating}
                        isNewsreelReady={isNewsreelReady}
                        newsreelProgress={newsreelProgress}
                        newsreelError={newsreelStatus.error}
                        showAskLibrary={showAskLibrary}
                        onOpenAskLibrary={openAskLibrary}
                        onCloseAskLibrary={() => setShowAskLibrary(false)}
                        onOpenDriveMode={openDriveMode}
                    />
                    {showDailyNewsreel && (
                        <div style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'var(--bg-primary)' }}>
                            <Suspense fallback={null}>
                                <Newsreel
                                    articles={getDailyNewsreelArticles(dailyNewsreelFeedId)}
                                    settings={settings}
                                    onClose={handleCloseDailyNewsreel}
                                    onArticleClick={handleArticleClick}
                                    isDailyNewsreel={true}
                                    sourceFeed={dailyNewsreelFeedId ? feeds.find(f => f.id === dailyNewsreelFeedId) || null : null}
                                    feeds={feeds}
                                    onSelectSourceFeed={(newFeedId) => setDailyNewsreelFeedId(newFeedId)}
                                />
                            </Suspense>
                        </div>
                    )}
                </>
            ) : (
                /* Classic Layout */
                <div className="app">
                    <Toolbar
                        onRefresh={handleRefresh}
                        isRefreshing={isRefreshing}
                        settings={settings}
                        onSettingsChange={handleSettingsChange}
                        feeds={feeds}
                        onOpenNewsreel={handleOpenNewsreel}
                        onOpenDailyNewsreel={handleOpenDailyNewsreel}
                        selectedCount={selectedArticleIds.size}
                        onClearAllData={handleClearAllData}
                        onImportOPML={handleImportOPML}
                        articles={articles}
                        onShowTutorial={handleShowTutorial}
                        hideButtons={true}
                        setOpenSettingsRef={(fn) => { openSettingsRef.current = fn; }}
                        onOpenAskLibrary={openAskLibrary}
                        onOpenDriveMode={openDriveMode}
                    />
                    <div className="app-content" data-mobile-view={mobileView}>
                        <div style={{ width: sidebarWidth, flexShrink: 0, display: 'flex' }}>
                            <Sidebar
                                feeds={feeds}
                                selectedFeedId={selectedFeedId}
                                onSelectFeed={handleSelectFeed}
                                onAddFeed={handleAddFeed}
                                onRemoveFeed={handleRemoveFeed}
                                onRenameFeed={handleRenameFeed}
                                onUpdateFeed={handleUpdateFeed}
                                articles={articles}
                                searchQuery={searchQuery}
                                onSearchChange={setSearchQuery}
                                onMarkAllAsRead={handleMarkAllAsRead}
                                onMarkFeedAsRead={handleMarkFeedAsRead}
                                onRefreshFeed={handleRefreshSingleFeed}
                                settings={settings}
                                onRefresh={handleRefresh}
                                isRefreshing={isRefreshing}
                                onOpenSettings={() => openSettingsRef.current?.()}
                                onOpenDailyNewsreel={handleOpenDailyNewsreel}
                                onOpenSourceDailyNewsreel={handleOpenSourceDailyNewsreel}
                                onOpenAskLibrary={openAskLibrary}
                                onOpenDriveMode={openDriveMode}
                            />
                        </div>
                        <div
                            className="resize-handle"
                            onMouseDown={() => setIsResizingSidebar(true)}
                        />
                        <div className="article-list-container" style={{ width: articleListWidth }}>
                            <ArticleList
                                key={selectedFeedId || 'all'}
                                articles={filteredArticles}
                                selectedArticle={selectedArticle}
                                selectedArticleIds={selectedArticleIds}
                                onSelectArticle={handleSelectArticle}
                                onToggleRead={handleToggleRead}
                                onToggleSaved={handleToggleSaved}
                                onDeleteArticle={handleDeleteArticle}
                                title={searchQuery.trim() ? `Search Results (${filteredArticles.length})` : !selectedFeedId ? 'All Articles' : selectedFeedId === 'read' ? 'Read Articles' : selectedFeedId === 'saved' ? 'Saved Articles' : feeds.find(f => f.id === selectedFeedId)?.title || 'Articles'}
                                icon={!selectedFeedId ? undefined : selectedFeedId === 'read' || selectedFeedId === 'saved' ? undefined : feeds.find(f => f.id === selectedFeedId)?.icon}
                                onBack={() => setMobileView('feeds')}
                                settings={settings}
                                isFeedSelected={!!selectedFeedId && selectedFeedId !== 'read' && selectedFeedId !== 'saved'}
                                onOpenFeedNewsreel={selectedFeedId && selectedFeedId !== 'read' && selectedFeedId !== 'saved' ? () => handleOpenSourceDailyNewsreel(selectedFeedId) : undefined}
                            />
                        </div>

                        <div
                            className="resize-handle"
                            onMouseDown={() => setIsResizingArticleList(true)}
                        />
                        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                            {showAskLibrary ? (
                                <Suspense fallback={null}>
                                    <AskLibrary
                                        articles={articles}
                                        feeds={feeds}
                                        settings={settings}
                                        embedded={true}
                                        onClose={() => {
                                            setShowAskLibrary(false);
                                            setMobileView('articles');
                                        }}
                                        onSelectArticle={(article) => {
                                            handleSelectArticle(article);
                                            setShowAskLibrary(false);
                                        }}
                                        onToggleSaved={handleToggleSaved}
                                        onDeleteArticle={handleDeleteArticle}
                                    />
                                </Suspense>
                            ) : showDailyNewsreel ? (
                                <Suspense fallback={null}>
                                    <Newsreel
                                        articles={getDailyNewsreelArticles(dailyNewsreelFeedId)}
                                        settings={settings}
                                        onClose={() => {
                                            setShowDailyNewsreel(false);
                                            setMobileView('articles');
                                        }}
                                        onArticleClick={handleArticleClick}
                                        isDailyNewsreel={true}
                                        sourceFeed={dailyNewsreelFeedId ? feeds.find(f => f.id === dailyNewsreelFeedId) || null : null}
                                        feeds={feeds}
                                        onSelectSourceFeed={(newFeedId) => setDailyNewsreelFeedId(newFeedId)}
                                    />
                                </Suspense>
                            ) : showNewsreel ? (
                                <Suspense fallback={null}>
                                    <Newsreel
                                        articles={articles.filter(a => selectedArticleIds.has(a.id))}
                                        settings={settings}
                                        onClose={() => setShowNewsreel(false)}
                                        onArticleClick={handleArticleClick}
                                    />
                                </Suspense>
                            ) : (
                                <ArticleView
                                    article={selectedArticle}
                                    feed={feeds.find(f => f.id === selectedArticle?.feedId)}
                                    settings={settings}
                                    allArticles={articles}
                                    onClose={() => {
                                        setSelectedArticle(null);
                                        setMobileView('articles');
                                    }}
                                    onDelete={handleDeleteArticle}
                                    onToggleSaved={handleToggleSaved}
                                    onSelectArticle={(article) => handleArticleClick(article)}
                                />
                            )}
                        </div>
                    </div>
                </div>
            )}

            {showWelcomeTour && (
                <Suspense fallback={null}>
                    <WelcomeTour onComplete={handleWelcomeTourComplete} onSelectFirstArticle={handleSelectFirstArticleForTour} />
                </Suspense>
            )}

            {/* Newsreel background generation toast notification */}
            {newsreelToast && (() => {
                const toastScopeState = getNewsreelState(toastFeedIdRef.current);
                return (
                <div
                    className="newsreel-toast"
                    onClick={() => {
                        const targetFeedId = toastFeedIdRef.current;
                        const targetState = getNewsreelState(targetFeedId);
                        if (!targetState.isGenerating && targetState.summary) {
                            setDailyNewsreelFeedId(targetFeedId);
                            setShowDailyNewsreel(true);
                            setNewsreelToast(null);
                        }
                    }}
                    style={{
                        position: 'fixed',
                        bottom: '20px',
                        left: '50%',
                        transform: 'translateX(-50%)',
                        background: 'var(--accent-color, #007aff)',
                        color: 'white',
                        padding: '12px 24px',
                        borderRadius: '8px',
                        boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
                        zIndex: 9999,
                        cursor: toastScopeState.isGenerating ? 'default' : 'pointer',
                        fontSize: '14px',
                        fontWeight: 500,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px'
                    }}
                >
                    {toastScopeState.isGenerating && (
                        <span className="spinner" style={{
                            width: '16px',
                            height: '16px',
                            border: '2px solid rgba(255,255,255,0.3)',
                            borderTopColor: 'white',
                            borderRadius: '50%',
                            animation: 'spin 1s linear infinite'
                        }} />
                    )}
                    {newsreelToast}
                </div>
                );
            })()}
        </>
    );
}

export default App;
