import { useState, useRef, useEffect, useMemo, useCallback, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { formatDistanceToNow } from 'date-fns';
import {
    Rss, Home, Bookmark, List, Settings,
    ChevronRight, ChevronLeft, ChevronUp, ChevronDown,
    RefreshCw, Newspaper, CheckCheck, Trash2, Search, X, Plus,
    Sparkles, ArrowLeft, ArrowDownAZ, ArrowUpAZ, Clock, Calendar,
    CheckCircle2, Gauge, Compass, Menu, SlidersHorizontal,
    Headphones, Video, Globe, Star, Inbox, BookOpen
} from 'lucide-react';
import { Article, Feed, AppSettings } from '../types';
import FeedDiscovery from './FeedDiscovery';
import FeedSettingsModal from './FeedSettingsModal';
import ArticleView from './ArticleView';
import { isAndroid } from '../utils/platform';
import { cleanTextFast } from '../utils/textUtils';
import './ModernLayout.css';

const AskLibrary = lazy(() => import('./AskLibrary'));

interface ModernLayoutProps {
    feeds: Feed[];
    articles: Article[];
    settings: AppSettings;
    selectedArticle: Article | null;
    onSelectArticle: (article: Article) => void;
    onClearSelection?: () => void;
    onRefresh: () => void;
    onOpenSettings: () => void;
    onOpenDailyNewsreel: () => void;
    onOpenSourceDailyNewsreel?: (feedId: string) => void;
    onMarkAllAsRead: () => void;
    onToggleSaved: (article: Article) => void;
    onDeleteArticle: (article: Article) => void;
    onAddFeed: (url: string) => Promise<void>;
    onRemoveFeed: (feedId: string) => void;
    onUpdateFeed?: (feedId: string, updates: Partial<Feed>) => void;
    onRefreshFeed: (feedId: string) => Promise<void>;
    onMarkFeedAsRead: (feedId: string) => void;
    isRefreshing: boolean;
    isNewsreelGenerating?: boolean;
    isNewsreelReady?: boolean;
    newsreelProgress?: string;
    newsreelError?: string | null;
    showAskLibrary?: boolean;
    onOpenAskLibrary?: () => void;
    onCloseAskLibrary?: () => void;
    onOpenDriveMode?: () => void;
}

const PAGE_SIZE = 30;

function formatRelativeDate(pubDate?: Date | string): string {
    if (!pubDate) return '';
    try {
        const d = pubDate instanceof Date ? pubDate : new Date(pubDate);
        if (Number.isNaN(d.getTime())) return '';
        return formatDistanceToNow(d, { addSuffix: true })
            .replace(/^about\s+/i, '')
            .replace(/\s+less than a minute ago$/i, 'just now');
    } catch {
        return '';
    }
}

export default function ModernLayout({
    feeds,
    articles,
    settings,
    selectedArticle,
    onSelectArticle,
    onClearSelection,
    onRefresh,
    onOpenSettings,
    onOpenDailyNewsreel,
    onOpenSourceDailyNewsreel,
    onMarkAllAsRead,
    onMarkFeedAsRead,
    onToggleSaved,
    onDeleteArticle,
    onAddFeed,
    onRemoveFeed,
    onUpdateFeed,
    onRefreshFeed,
    isRefreshing,
    isNewsreelGenerating,
    isNewsreelReady,
    newsreelProgress,
    newsreelError,
    showAskLibrary,
    onOpenAskLibrary,
    onCloseAskLibrary,
    onOpenDriveMode
}: ModernLayoutProps) {
    const [sidebarExpanded, setSidebarExpanded] = useState(false);
    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [activeSection, setActiveSection] = useState<'home' | 'saved' | 'read' | 'feeds'>('home');
    const [activeFeedId, setActiveFeedId] = useState<string | null>(null);
    const [articleFilter, setArticleFilter] = useState<'unread' | 'all'>('unread');
    const [stripCollapsed, setStripCollapsed] = useState(false);
    const [articleViewMode, setArticleViewMode] = useState<'reader' | 'browser'>('reader');
    const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
    const [searchQuery, setSearchQuery] = useState('');
    const [showSearch, setShowSearch] = useState(false);
    const [feedSort, setFeedSort] = useState<'alpha-asc' | 'alpha-desc' | 'newest' | 'oldest'>('newest');

    // Carousel scroll state
    const [canScrollLeft, setCanScrollLeft] = useState(false);
    const [canScrollRight, setCanScrollRight] = useState(false);

    // Image / icon fallback tracking
    const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set());
    const [failedIcons, setFailedIcons] = useState<Set<string>>(() => new Set());

    // Modals state
    const [showDiscovery, setShowDiscovery] = useState(false);
    const [isAddingFeed, setIsAddingFeed] = useState(false);
    const [newFeedUrl, setNewFeedUrl] = useState('');
    const [settingsFeed, setSettingsFeed] = useState<Feed | null>(null);

    const sidebarRef = useRef<HTMLDivElement>(null);
    const carouselRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const embeddedViewRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const keyboardNavRef = useRef(false);

    const handleArticleViewModeChange = useCallback((mode: 'reader' | 'browser') => {
        setArticleViewMode(mode);
    }, []);

    const handleWebViewScrollFold = useCallback((folded: boolean) => {
        const scroller = contentRef.current;
        const embedded = embeddedViewRef.current;
        if (!scroller || !embedded) return;

        if (folded) {
            if (embedded.offsetTop > 0 && scroller.scrollTop < embedded.offsetTop - 4) {
                scroller.scrollTo({ top: embedded.offsetTop, behavior: 'smooth' });
            }
        } else if (scroller.scrollTop > 4) {
            scroller.scrollTo({ top: 0, behavior: 'smooth' });
        }
    }, []);

    const androidMode = isAndroid();
    const isFeedsGrid = activeSection === 'feeds' && !activeFeedId;

    const feedById = useMemo(() => {
        const map = new Map<string, Feed>();
        for (const f of feeds) map.set(f.id, f);
        return map;
    }, [feeds]);

    const { latestByFeed, unreadByFeed, totalUnreadCount } = useMemo(() => {
        const latest = new Map<string, number>();
        const unread = new Map<string, number>();
        let totalUnread = 0;
        for (const art of articles) {
            const time = art.pubDate ? new Date(art.pubDate).getTime() : 0;
            const prev = latest.get(art.feedId) || 0;
            if (time > prev) {
                latest.set(art.feedId, time);
            }
            if (!art.isRead) {
                unread.set(art.feedId, (unread.get(art.feedId) || 0) + 1);
                totalUnread++;
            }
        }
        return { latestByFeed: latest, unreadByFeed: unread, totalUnreadCount: totalUnread };
    }, [articles]);

    const sortedFeeds = useMemo(() => {
        return [...feeds].sort((a, b) => {
            if (feedSort === 'alpha-asc') return a.title.localeCompare(b.title);
            if (feedSort === 'alpha-desc') return b.title.localeCompare(a.title);
            const dateA = latestByFeed.get(a.id) || 0;
            const dateB = latestByFeed.get(b.id) || 0;
            if (feedSort === 'newest') return dateB - dateA;
            if (feedSort === 'oldest') return dateA - dateB;
            return 0;
        });
    }, [feeds, latestByFeed, feedSort]);

    const filteredFeeds = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return sortedFeeds;
        return sortedFeeds.filter(feed =>
            feed.title.toLowerCase().includes(q) ||
            (feed.category && feed.category.toLowerCase().includes(q)) ||
            feed.url.toLowerCase().includes(q)
        );
    }, [sortedFeeds, searchQuery]);

    const sortedArticles = useMemo(() => {
        return [...articles].sort((a, b) => {
            const dateA = a.pubDate ? new Date(a.pubDate).getTime() : 0;
            const dateB = b.pubDate ? new Date(b.pubDate).getTime() : 0;
            return dateB - dateA;
        });
    }, [articles]);

    const liveSelectedArticle = useMemo(() => {
        if (!selectedArticle) return null;
        return articles.find(a => a.id === selectedArticle.id) || selectedArticle;
    }, [selectedArticle, articles]);

    const filteredArticles = useMemo(() => {
        const query = searchQuery.trim().toLowerCase();
        return sortedArticles.filter(article => {
            if (query) {
                const matchesSearch = (
                    article.title.toLowerCase().includes(query) ||
                    (article.cleanTitle && article.cleanTitle.toLowerCase().includes(query)) ||
                    article.feedTitle?.toLowerCase().includes(query) ||
                    article.contentSnippet?.toLowerCase().includes(query)
                );
                if (!matchesSearch) return false;
                if (activeSection === 'saved') return article.isSaved;
                if (activeSection === 'read') return article.isRead;
                return true;
            }

            if (activeSection === 'saved') return article.isSaved;
            if (activeSection === 'read') return article.isRead;
            if (activeSection === 'feeds' && activeFeedId) {
                return article.feedId === activeFeedId;
            }
            return true;
        });
    }, [sortedArticles, searchQuery, activeSection, activeFeedId]);

    const supportsUnreadToggle = (activeSection === 'home' || (activeSection === 'feeds' && Boolean(activeFeedId))) && !searchQuery.trim();

    const carouselPool = useMemo(() => {
        if (supportsUnreadToggle && articleFilter === 'unread') {
            return filteredArticles.filter(
                a => !a.isRead || (liveSelectedArticle && a.id === liveSelectedArticle.id)
            );
        }
        return filteredArticles;
    }, [filteredArticles, supportsUnreadToggle, articleFilter, liveSelectedArticle]);

    const carouselArticles = useMemo(
        () => carouselPool.slice(0, visibleCount),
        [carouselPool, visibleCount]
    );
    const hasMoreArticles = carouselPool.length > visibleCount;

    const featuredArticle = liveSelectedArticle || carouselArticles[0] || filteredArticles[0] || null;
    const isBrowserViewActive = !isFeedsGrid && Boolean(featuredArticle) && articleViewMode === 'browser';
    const sectionUnreadCount = useMemo(
        () => filteredArticles.filter(a => !a.isRead).length,
        [filteredArticles]
    );

    const navigateSection = useCallback((section: 'home' | 'saved' | 'read' | 'feeds', feedId: string | null = null) => {
        if (section === 'feeds' && !feedId) {
            setArticleViewMode('reader');
        }
        onCloseAskLibrary?.();
        setActiveSection(section);
        setActiveFeedId(feedId);
        setMobileDrawerOpen(false);
        onClearSelection?.();
        contentRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    }, [onClearSelection, onCloseAskLibrary]);

    // Reset pagination & carousel scroll when view/filter/search changes
    useEffect(() => {
        setVisibleCount(PAGE_SIZE);
        if (carouselRef.current) {
            carouselRef.current.scrollTo({ left: 0, behavior: 'auto' });
        }
    }, [activeSection, activeFeedId, articleFilter, searchQuery]);

    // Measure real carousel scroll overflow
    const updateCarouselScrollState = useCallback(() => {
        const el = carouselRef.current;
        if (!el) {
            setCanScrollLeft(false);
            setCanScrollRight(false);
            return;
        }
        setCanScrollLeft(el.scrollLeft > 4);
        setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    }, []);

    useEffect(() => {
        updateCarouselScrollState();
        const el = carouselRef.current;
        if (!el) return;

        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(() => updateCarouselScrollState());
            ro.observe(el);
            return () => ro.disconnect();
        }
        window.addEventListener('resize', updateCarouselScrollState);
        return () => window.removeEventListener('resize', updateCarouselScrollState);
    }, [carouselArticles.length, stripCollapsed, isFeedsGrid, updateCarouselScrollState]);

    // Scroll active card into view when navigating with keyboard
    useEffect(() => {
        if (!keyboardNavRef.current || !featuredArticle || !carouselRef.current) return;
        keyboardNavRef.current = false;
        const card = carouselRef.current.querySelector<HTMLElement>(
            `.carousel-card[data-article-id="${CSS.escape(featuredArticle.id)}"]`
        );
        if (card) {
            card.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
        }
    }, [featuredArticle?.id]);

    // Focus search input when opening search
    useEffect(() => {
        if (showSearch) {
            searchInputRef.current?.focus();
        }
    }, [showSearch]);

    // Handle clicking outside sidebar to close it
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (sidebarRef.current && !sidebarRef.current.contains(event.target as Node)) {
                setSidebarExpanded(false);
            }
        };

        if (sidebarExpanded) {
            document.addEventListener('mousedown', handleClickOutside);
        }
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [sidebarExpanded]);

    const stepArticle = useCallback((direction: 'left' | 'right') => {
        if (carouselArticles.length === 0) return;
        const currentIdx = featuredArticle
            ? carouselArticles.findIndex(a => a.id === featuredArticle.id)
            : -1;
        let nextIdx: number;
        if (currentIdx === -1) {
            nextIdx = 0;
        } else {
            nextIdx = direction === 'right'
                ? Math.min(carouselArticles.length - 1, currentIdx + 1)
                : Math.max(0, currentIdx - 1);
        }
        if (nextIdx !== currentIdx || currentIdx === -1) {
            keyboardNavRef.current = true;
            onSelectArticle(carouselArticles[nextIdx]);
        }
    }, [carouselArticles, featuredArticle, onSelectArticle]);

    const scrollCarousel = (direction: 'left' | 'right') => {
        if (stripCollapsed) {
            stepArticle(direction);
            return;
        }
        const el = carouselRef.current;
        if (!el) return;
        const step = Math.max(240, Math.floor(el.clientWidth * 0.75));
        el.scrollBy({
            left: direction === 'left' ? -step : step,
            behavior: 'smooth'
        });
    };

    // Keyboard shortcuts: /, Escape, j/k, ArrowLeft/ArrowRight
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            const isEditable = target && (
                target.tagName === 'INPUT' ||
                target.tagName === 'TEXTAREA' ||
                target.tagName === 'SELECT' ||
                target.isContentEditable
            );

            if (e.key === 'Escape') {
                if (isAddingFeed) {
                    setIsAddingFeed(false);
                    return;
                }
                if (showDiscovery) {
                    setShowDiscovery(false);
                    return;
                }
                if (settingsFeed) {
                    setSettingsFeed(null);
                    return;
                }
                if (mobileDrawerOpen) {
                    setMobileDrawerOpen(false);
                    return;
                }
                if (showSearch || searchQuery) {
                    setShowSearch(false);
                    setSearchQuery('');
                    return;
                }
                return;
            }

            if (isEditable || e.metaKey || e.ctrlKey || e.altKey) return;
            if (isAddingFeed || showDiscovery || settingsFeed || showAskLibrary) return;

            if (e.key === '/') {
                e.preventDefault();
                setShowSearch(true);
                setTimeout(() => searchInputRef.current?.focus(), 0);
                return;
            }

            if (!isFeedsGrid && carouselArticles.length > 0) {
                if (e.key === 'ArrowRight' || e.key === 'j') {
                    e.preventDefault();
                    stepArticle('right');
                } else if (e.key === 'ArrowLeft' || e.key === 'k') {
                    e.preventDefault();
                    stepArticle('left');
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [
        isAddingFeed,
        showDiscovery,
        settingsFeed,
        showAskLibrary,
        mobileDrawerOpen,
        showSearch,
        searchQuery,
        isFeedsGrid,
        carouselArticles.length,
        stepArticle
    ]);

    const handleAddFeedSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const raw = newFeedUrl.trim();
        if (!raw) return;

        let feedUrl = raw;
        try {
            const { convertPodcastUrlToRss, isPodcastPlatformUrl } = await import('../podcastService');
            if (isPodcastPlatformUrl(feedUrl)) {
                feedUrl = await convertPodcastUrlToRss(feedUrl);
            }
        } catch (error) {
            console.error('Failed to convert podcast URL:', error);
            alert('Failed to resolve podcast URL. Please check the link and try again.');
            return;
        }

        try {
            await onAddFeed(feedUrl);
            setNewFeedUrl('');
            setIsAddingFeed(false);
        } catch (error) {
            // App.tsx's handleAddFeed already displays the error alert
            console.error('Failed to add feed:', error);
        }
    };

    const getArticleImage = (article: Article): string | null => {
        if (failedImages.has(article.id)) return null;
        if (article.image) return article.image;
        if (article.content) {
            const imgMatch = article.content.match(/<img[^>]+src=["']([^"']+)["']/i);
            if (imgMatch) return imgMatch[1];
        }
        if (article.enclosure?.url && article.enclosure.type?.startsWith('image/')) {
            return article.enclosure.url;
        }
        return null;
    };

    const getFeedIcon = (article: Article): string => {
        const iconKey = article.feedId || article.id;
        if (failedIcons.has(iconKey)) return '';
        const feed = feedById.get(article.feedId);
        if (feed?.icon) return feed.icon;
        try {
            return `https://www.google.com/s2/favicons?domain=${new URL(article.link).hostname}&sz=64`;
        } catch {
            return '';
        }
    };

    const markImageFailed = (articleId: string) => {
        setFailedImages(prev => {
            if (prev.has(articleId)) return prev;
            const next = new Set(prev);
            next.add(articleId);
            return next;
        });
    };

    const markIconFailed = (iconKey: string) => {
        setFailedIcons(prev => {
            if (prev.has(iconKey)) return prev;
            const next = new Set(prev);
            next.add(iconKey);
            return next;
        });
    };

    const activeFeed = activeFeedId ? feedById.get(activeFeedId) : undefined;
    const isSidebarVisibleLabel = sidebarExpanded || mobileDrawerOpen;

    const currentArticleIdx = featuredArticle
        ? carouselArticles.findIndex(a => a.id === featuredArticle.id)
        : -1;
    const prevDisabled = stripCollapsed
        ? carouselArticles.length === 0 || currentArticleIdx <= 0
        : !canScrollLeft;
    const nextDisabled = stripCollapsed
        ? carouselArticles.length === 0 || currentArticleIdx >= carouselArticles.length - 1
        : !canScrollRight;

    const renderEmptyMessage = () => {
        if (feeds.length === 0) {
            return {
                icon: <Rss size={28} />,
                title: 'No feeds subscribed yet',
                description: 'Add your favorite RSS feeds, podcasts, or discover curated sources to get started.',
                actions: (
                    <>
                        <button className="modern-cta-btn primary" onClick={() => setIsAddingFeed(true)}>
                            <Plus size={16} />
                            <span>Add Feed</span>
                        </button>
                        <button className="modern-cta-btn" onClick={() => setShowDiscovery(true)}>
                            <Compass size={16} />
                            <span>Discover Feeds</span>
                        </button>
                    </>
                )
            };
        }
        if (searchQuery.trim()) {
            return {
                icon: <Search size={28} />,
                title: 'No matching articles',
                description: `Nothing matched "${searchQuery.trim()}". Try a different keyword.`,
                actions: (
                    <button className="modern-cta-btn" onClick={() => { setSearchQuery(''); setShowSearch(false); }}>
                        <X size={16} />
                        <span>Clear Search</span>
                    </button>
                )
            };
        }
        if (supportsUnreadToggle && articleFilter === 'unread' && filteredArticles.length > 0) {
            return {
                icon: <CheckCircle2 size={28} />,
                title: "You're all caught up!",
                description: 'No unread articles remaining in this view.',
                actions: (
                    <button className="modern-cta-btn primary" onClick={() => setArticleFilter('all')}>
                        <BookOpen size={16} />
                        <span>Show All Articles</span>
                    </button>
                )
            };
        }
        if (activeSection === 'saved') {
            return {
                icon: <Bookmark size={28} />,
                title: 'No saved articles yet',
                description: 'Click the star icon on any article to bookmark it for later reading.',
                actions: (
                    <button className="modern-cta-btn" onClick={() => navigateSection('home')}>
                        <Home size={16} />
                        <span>Browse Home</span>
                    </button>
                )
            };
        }
        if (activeSection === 'read') {
            return {
                icon: <Inbox size={28} />,
                title: 'No read articles yet',
                description: 'Articles you open will appear here so you can revisit them anytime.',
                actions: (
                    <button className="modern-cta-btn" onClick={() => navigateSection('home')}>
                        <Home size={16} />
                        <span>Browse Home</span>
                    </button>
                )
            };
        }
        return {
            icon: <Newspaper size={28} />,
            title: 'No articles available',
            description: 'Refresh your feeds to fetch the latest stories.',
            actions: (
                <button className="modern-cta-btn primary" onClick={onRefresh}>
                    <RefreshCw size={16} className={isRefreshing ? 'spinning' : ''} />
                    <span>Refresh Feeds</span>
                </button>
            )
        };
    };

    const emptyState = carouselArticles.length === 0 ? renderEmptyMessage() : null;

    return (
        <div className={`modern-layout ${androidMode ? 'android' : ''}`}>
            {/* Android Top Bar */}
            {androidMode && (
                <div className="android-topbar">
                    <div className="android-topbar-icons">
                        <button
                            className={`android-icon ${!showAskLibrary && activeSection === 'home' ? 'active' : ''}`}
                            onClick={() => navigateSection('home')}
                            title="Home"
                        >
                            <Home size={24} />
                        </button>

                        <button
                            className={`android-icon ${!showAskLibrary && activeSection === 'saved' ? 'active' : ''}`}
                            onClick={() => navigateSection('saved')}
                            title="Saved"
                        >
                            <Bookmark size={24} />
                        </button>

                        <button
                            className={`android-icon ${!showAskLibrary && isFeedsGrid ? 'active' : ''}`}
                            onClick={() => navigateSection('feeds', null)}
                            title="Feeds"
                        >
                            <List size={24} />
                        </button>

                        <button
                            className={`android-icon ${!showAskLibrary && activeSection === 'read' ? 'active' : ''}`}
                            onClick={() => navigateSection('read')}
                            title="Read"
                        >
                            <CheckCircle2 size={24} />
                        </button>

                        <button
                            className="android-icon"
                            onClick={() => setIsAddingFeed(true)}
                            title="Add Feed"
                        >
                            <Plus size={24} />
                        </button>

                        <button
                            className="android-icon"
                            onClick={() => setShowDiscovery(true)}
                            title="Discover Feeds"
                        >
                            <Compass size={24} />
                        </button>

                        <button
                            className="android-icon"
                            onClick={onOpenDailyNewsreel}
                            title="Daily Newsreel"
                        >
                            {isNewsreelGenerating ? (
                                <RefreshCw size={24} className="spinning" />
                            ) : (
                                <div style={{ position: 'relative', display: 'flex' }}>
                                    <Newspaper size={24} />
                                    {isNewsreelReady && <div className="notification-dot" />}
                                </div>
                            )}
                        </button>

                        <button
                            className="android-icon"
                            onClick={onRefresh}
                            title="Refresh"
                        >
                            <RefreshCw size={24} className={isRefreshing ? 'spinning' : ''} />
                        </button>

                        <button
                            className="android-icon"
                            onClick={onMarkAllAsRead}
                            title="Mark All as Read"
                        >
                            <CheckCheck size={24} />
                        </button>

                        {onOpenAskLibrary && (
                            <button
                                className={`android-icon ${showAskLibrary ? 'active' : ''}`}
                                onClick={onOpenAskLibrary}
                                title="Ask AI Library"
                            >
                                <Sparkles size={24} />
                            </button>
                        )}

                        {onOpenDriveMode && (
                            <button
                                className="android-icon"
                                onClick={onOpenDriveMode}
                                title="Drive Time Player"
                            >
                                <Gauge size={24} />
                            </button>
                        )}

                        <button
                            className="android-icon"
                            onClick={onOpenSettings}
                            title="Settings"
                        >
                            <Settings size={24} />
                        </button>
                    </div>
                </div>
            )}

            {/* Mobile drawer backdrop (non-Android narrow viewports) */}
            {!androidMode && mobileDrawerOpen && (
                <div
                    className="modern-sidebar-backdrop"
                    onClick={() => setMobileDrawerOpen(false)}
                />
            )}

            {/* Slim Icon Sidebar - Desktop/Web overlay */}
            {!androidMode && (
                <aside
                    ref={sidebarRef}
                    className={`modern-sidebar ${sidebarExpanded ? 'expanded' : ''} ${mobileDrawerOpen ? 'drawer-open' : ''}`}
                    onMouseEnter={() => {
                        if (window.innerWidth > 768) setSidebarExpanded(true);
                    }}
                    onMouseLeave={() => {
                        if (window.innerWidth > 768) setSidebarExpanded(false);
                    }}
                >
                    <div className="sidebar-top">
                        {/* App Logo */}
                        <div className="sidebar-logo" onClick={() => setSidebarExpanded(!sidebarExpanded)}>
                            <Rss size={22} />
                            {isSidebarVisibleLabel && <span>SimonReads</span>}
                        </div>

                        <button
                            className={`sidebar-icon ${!showAskLibrary && activeSection === 'home' ? 'active' : ''}`}
                            onClick={() => navigateSection('home')}
                            title="Home"
                        >
                            <span className="sidebar-icon-box">
                                <Home size={20} />
                                {totalUnreadCount > 0 && !isSidebarVisibleLabel && (
                                    <span className="sidebar-dot" />
                                )}
                            </span>
                            {isSidebarVisibleLabel && (
                                <>
                                    <span className="sidebar-label">Home</span>
                                    {totalUnreadCount > 0 && (
                                        <span className="sidebar-badge">
                                            {totalUnreadCount > 999 ? '999+' : totalUnreadCount}
                                        </span>
                                    )}
                                </>
                            )}
                        </button>

                        <button
                            className={`sidebar-icon ${!showAskLibrary && activeSection === 'saved' ? 'active' : ''}`}
                            onClick={() => navigateSection('saved')}
                            title="Saved Articles"
                        >
                            <span className="sidebar-icon-box">
                                <Bookmark size={20} />
                            </span>
                            {isSidebarVisibleLabel && <span className="sidebar-label">Saved</span>}
                        </button>

                        <button
                            className={`sidebar-icon ${!showAskLibrary && activeSection === 'feeds' ? 'active' : ''}`}
                            onClick={() => navigateSection('feeds', null)}
                            title="Manage Feeds"
                        >
                            <span className="sidebar-icon-box">
                                <List size={20} />
                            </span>
                            {isSidebarVisibleLabel && (
                                <>
                                    <span className="sidebar-label">Feeds</span>
                                    {feeds.length > 0 && (
                                        <span className="sidebar-badge subtle">{feeds.length}</span>
                                    )}
                                </>
                            )}
                        </button>

                        <button
                            className={`sidebar-icon ${!showAskLibrary && activeSection === 'read' ? 'active' : ''}`}
                            onClick={() => navigateSection('read')}
                            title="Read Articles"
                        >
                            <span className="sidebar-icon-box">
                                <CheckCircle2 size={20} />
                            </span>
                            {isSidebarVisibleLabel && <span className="sidebar-label">Read</span>}
                        </button>

                        <div className="sidebar-divider" />

                        <button
                            className="sidebar-icon"
                            onClick={() => { setMobileDrawerOpen(false); setIsAddingFeed(true); }}
                            title="Add Feed"
                        >
                            <span className="sidebar-icon-box">
                                <Plus size={20} />
                            </span>
                            {isSidebarVisibleLabel && <span className="sidebar-label">Add Feed</span>}
                        </button>

                        <button
                            className="sidebar-icon"
                            onClick={() => { setMobileDrawerOpen(false); setShowDiscovery(true); }}
                            title="Discover Feeds"
                        >
                            <span className="sidebar-icon-box">
                                <Compass size={20} />
                            </span>
                            {isSidebarVisibleLabel && <span className="sidebar-label">Discover</span>}
                        </button>

                        {onOpenAskLibrary && (
                            <button
                                className={`sidebar-icon ${showAskLibrary ? 'active' : ''}`}
                                onClick={() => { setMobileDrawerOpen(false); onOpenAskLibrary(); }}
                                title="Ask My Library (Cmd+Shift+K)"
                            >
                                <span className="sidebar-icon-box">
                                    <Sparkles size={20} />
                                </span>
                                {isSidebarVisibleLabel && <span className="sidebar-label">Ask AI</span>}
                            </button>
                        )}

                        {onOpenDriveMode && (
                            <button
                                className="sidebar-icon"
                                onClick={() => { setMobileDrawerOpen(false); onOpenDriveMode(); }}
                                title="Drive Time Audio Player"
                            >
                                <span className="sidebar-icon-box">
                                    <Gauge size={20} />
                                </span>
                                {isSidebarVisibleLabel && <span className="sidebar-label">Drive Time</span>}
                            </button>
                        )}

                        <button
                            className="sidebar-icon"
                            onClick={() => { setMobileDrawerOpen(false); onOpenDailyNewsreel(); }}
                            title={isNewsreelGenerating ? (newsreelProgress || 'Generating...') : isNewsreelReady ? 'Newsreel Ready! Click to open.' : 'Daily Newsreel'}
                        >
                            <span className="sidebar-icon-box" style={{ position: 'relative' }}>
                                {isNewsreelGenerating ? (
                                    <RefreshCw size={20} className="spinning" />
                                ) : (
                                    <>
                                        <Newspaper size={20} />
                                        {isNewsreelReady && <div className="notification-dot" />}
                                    </>
                                )}
                            </span>
                            {isSidebarVisibleLabel && (
                                <span className="sidebar-label" style={{ fontSize: isNewsreelGenerating ? '12px' : undefined }}>
                                    {isNewsreelGenerating ? (newsreelProgress || 'Generating...') : isNewsreelReady ? 'Newsreel Ready' : 'Newsreel'}
                                </span>
                            )}
                        </button>

                        <button
                            className="sidebar-icon"
                            onClick={() => { setMobileDrawerOpen(false); onRefresh(); }}
                            title={isRefreshing ? 'Stop Refresh' : 'Refresh Feeds'}
                        >
                            <span className="sidebar-icon-box">
                                <RefreshCw size={20} className={isRefreshing ? 'spinning' : ''} />
                            </span>
                            {isSidebarVisibleLabel && (
                                <span className="sidebar-label">{isRefreshing ? 'Stop' : 'Refresh'}</span>
                            )}
                        </button>

                        <button
                            className="sidebar-icon"
                            onClick={() => { setMobileDrawerOpen(false); onMarkAllAsRead(); }}
                            title="Mark All as Read"
                        >
                            <span className="sidebar-icon-box">
                                <CheckCheck size={20} />
                            </span>
                            {isSidebarVisibleLabel && <span className="sidebar-label">Mark Read</span>}
                        </button>
                    </div>

                    <div className="sidebar-bottom">
                        <button
                            className="sidebar-icon"
                            onClick={() => { setMobileDrawerOpen(false); onOpenSettings(); }}
                            title="Settings"
                        >
                            <span className="sidebar-icon-box">
                                <Settings size={20} />
                            </span>
                            {isSidebarVisibleLabel && <span className="sidebar-label">Settings</span>}
                        </button>
                    </div>
                </aside>
            )}

            <div className="modern-main">
                {/* macOS hiddenInset titlebar drag strip */}
                {!androidMode && <div className="modern-titlebar-drag" />}

                {showAskLibrary ? (
                    <div className="modern-ask-host">
                        <Suspense fallback={null}>
                            <AskLibrary
                                articles={articles}
                                feeds={feeds}
                                settings={settings}
                                embedded={true}
                                onClose={() => onCloseAskLibrary?.()}
                                onSelectArticle={(article) => {
                                    onSelectArticle(article);
                                    onCloseAskLibrary?.();
                                }}
                                onToggleSaved={(id) => {
                                    const a = articles.find(x => x.id === id);
                                    if (a) onToggleSaved(a);
                                }}
                                onDeleteArticle={(id) => {
                                    const a = articles.find(x => x.id === id);
                                    if (a) onDeleteArticle(a);
                                }}
                                onOpenMobileMenu={!androidMode ? () => setMobileDrawerOpen(true) : undefined}
                            />
                        </Suspense>
                    </div>
                ) : (
                <div className="modern-content" ref={contentRef}>
                    {/* Newsreel Error Banner */}
                    {newsreelError && (
                        <div className="newsreel-error-banner">
                            <div className="newsreel-error-info">
                                <div className="newsreel-error-badge">!</div>
                                <div>
                                    <div className="newsreel-error-title">Newsreel Generation Failed</div>
                                    <div className="newsreel-error-desc">
                                        {newsreelError === 'QUOTA_EXCEEDED'
                                            ? 'All fallback models are also out of quota. Please try a different service or wait.'
                                            : newsreelError || 'The AI model could not generate the newsreel.'}
                                    </div>
                                </div>
                            </div>
                            <button className="modern-cta-btn" onClick={onOpenSettings}>
                                Open Settings
                            </button>
                        </div>
                    )}

                    {/* Header with Mobile Menu Toggle, Search & Stats */}
                    <div className="modern-header">
                        <div className="modern-header-left">
                            {!androidMode && (
                                <button
                                    className="mobile-sidebar-toggle"
                                    onClick={() => setMobileDrawerOpen(prev => !prev)}
                                    aria-label="Open navigation menu"
                                    title="Menu"
                                >
                                    <Menu size={20} />
                                </button>
                            )}
                            <div className="modern-search-container">
                                {showSearch || searchQuery ? (
                                    <div className="modern-search-input-wrapper">
                                        <span className="search-icon-wrapper">
                                            <Search size={16} />
                                        </span>
                                        <input
                                            ref={searchInputRef}
                                            type="text"
                                            placeholder={isFeedsGrid ? 'Search feeds...' : 'Search articles... (/)'}
                                            value={searchQuery}
                                            onChange={(e) => setSearchQuery(e.target.value)}
                                        />
                                        {searchQuery && (
                                            <span className="modern-search-count">
                                                {isFeedsGrid ? filteredFeeds.length : filteredArticles.length}
                                            </span>
                                        )}
                                        <button
                                            onClick={() => { setShowSearch(false); setSearchQuery(''); }}
                                            title="Clear search (Esc)"
                                            aria-label="Clear search"
                                        >
                                            <X size={16} />
                                        </button>
                                    </div>
                                ) : (
                                    <button
                                        className="modern-search-toggle"
                                        onClick={() => setShowSearch(true)}
                                        title={isFeedsGrid ? 'Search feeds (/)' : 'Search articles (/)'}
                                    >
                                        <Search size={18} />
                                        <span>{isFeedsGrid ? 'Search feeds...' : 'Search...'}</span>
                                        <kbd className="modern-search-kbd">/</kbd>
                                    </button>
                                )}
                            </div>
                        </div>

                        <div className="modern-header-stats">
                            <span className="modern-unread-pill">
                                {isFeedsGrid
                                    ? `${totalUnreadCount} unread`
                                    : `${sectionUnreadCount} unread`}
                            </span>
                        </div>
                    </div>

                    {/* Main Content: Feeds Grid OR Carousel + Embedded Reader */}
                    {isFeedsGrid ? (
                        <div className="feeds-section">
                            <div className="feeds-header">
                                <div className="feeds-header-left">
                                    <h2>Your Feeds</h2>
                                    <span className="modern-feed-count">
                                        {searchQuery.trim()
                                            ? `${filteredFeeds.length} / ${feeds.length} feeds`
                                            : `${feeds.length} feeds`}
                                    </span>
                                </div>
                                <div className="feeds-header-right">
                                    <div className="feeds-quick-actions">
                                        <button
                                            className="modern-cta-btn primary"
                                            onClick={() => setIsAddingFeed(true)}
                                        >
                                            <Plus size={15} />
                                            <span>Add</span>
                                        </button>
                                        <button
                                            className="modern-cta-btn"
                                            onClick={() => setShowDiscovery(true)}
                                        >
                                            <Compass size={15} />
                                            <span>Discover</span>
                                        </button>
                                    </div>
                                    <div className="feeds-sort-actions">
                                        <button
                                            className={`sort-action ${feedSort === 'alpha-asc' || feedSort === 'alpha-desc' ? 'active' : ''}`}
                                            onClick={() => setFeedSort(feedSort === 'alpha-asc' ? 'alpha-desc' : 'alpha-asc')}
                                            title={feedSort === 'alpha-asc' ? 'Click for Z-A' : feedSort === 'alpha-desc' ? 'Click for A-Z' : 'Sort Alphabetically'}
                                        >
                                            {feedSort === 'alpha-desc' ? <ArrowUpAZ size={15} /> : <ArrowDownAZ size={15} />}
                                            <span>{feedSort === 'alpha-desc' ? 'Z-A' : 'A-Z'}</span>
                                        </button>
                                        <button
                                            className={`sort-action ${feedSort === 'newest' ? 'active' : ''}`}
                                            onClick={() => setFeedSort('newest')}
                                            title="Sort by Newest Articles First"
                                        >
                                            <Clock size={15} />
                                            <span>Newest</span>
                                        </button>
                                        <button
                                            className={`sort-action ${feedSort === 'oldest' ? 'active' : ''}`}
                                            onClick={() => setFeedSort('oldest')}
                                            title="Sort by Oldest Articles First"
                                        >
                                            <Calendar size={15} />
                                            <span>Oldest</span>
                                        </button>
                                    </div>
                                </div>
                            </div>

                            {feeds.length === 0 ? (
                                <div className="modern-empty-state">
                                    <div className="modern-empty-icon"><Rss size={32} /></div>
                                    <h3>No feeds yet</h3>
                                    <p>Add an RSS feed, podcast link, or let AI discover sources tailored to your interests.</p>
                                    <div className="modern-empty-actions">
                                        <button className="modern-cta-btn primary" onClick={() => setIsAddingFeed(true)}>
                                            <Plus size={16} />
                                            <span>Add Feed</span>
                                        </button>
                                        <button className="modern-cta-btn" onClick={() => setShowDiscovery(true)}>
                                            <Compass size={16} />
                                            <span>Discover Feeds</span>
                                        </button>
                                    </div>
                                </div>
                            ) : filteredFeeds.length === 0 ? (
                                <div className="modern-empty-state">
                                    <div className="modern-empty-icon"><Search size={32} /></div>
                                    <h3>No feeds match "{searchQuery.trim()}"</h3>
                                    <p>Try a different feed name, category, or URL.</p>
                                    <div className="modern-empty-actions">
                                        <button className="modern-cta-btn" onClick={() => { setSearchQuery(''); setShowSearch(false); }}>
                                            <X size={16} />
                                            <span>Clear Search</span>
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <div className="feeds-grid">
                                    {filteredFeeds.map(feed => {
                                        const unreadCount = unreadByFeed.get(feed.id) || 0;
                                        const iconFailed = failedIcons.has(feed.id);
                                        const feedDisplayTitle = cleanTextFast(feed.title) || feed.title;
                                        return (
                                            <div
                                                key={feed.id}
                                                className="modern-feed-card"
                                                onClick={() => navigateSection('feeds', feed.id)}
                                            >
                                                <div className="modern-feed-card-top">
                                                    <div className="modern-feed-icon">
                                                        {feed.icon && !iconFailed ? (
                                                            <img
                                                                src={feed.icon}
                                                                alt=""
                                                                onError={() => markIconFailed(feed.id)}
                                                            />
                                                        ) : (
                                                            <Newspaper size={22} />
                                                        )}
                                                    </div>
                                                    <div className="modern-feed-details">
                                                        <h3 title={feedDisplayTitle}>{feedDisplayTitle}</h3>
                                                        <div className="modern-feed-meta">
                                                            {unreadCount > 0 ? (
                                                                <span className="modern-feed-unread">{unreadCount} unread</span>
                                                            ) : (
                                                                <span>All read</span>
                                                            )}
                                                            {feed.category && (
                                                                <span className="modern-feed-category">{feed.category}</span>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="modern-feed-actions">
                                                    {onOpenSourceDailyNewsreel && (
                                                        <button
                                                            className="modern-feed-action-btn"
                                                            data-tooltip="Daily Newsreel"
                                                            aria-label="Daily Newsreel"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                onOpenSourceDailyNewsreel(feed.id);
                                                            }}
                                                        >
                                                            <Newspaper size={15} />
                                                        </button>
                                                    )}
                                                    {unreadCount > 0 && (
                                                        <button
                                                            className="modern-feed-action-btn"
                                                            data-tooltip="Mark All Read"
                                                            aria-label="Mark All Read"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                onMarkFeedAsRead(feed.id);
                                                            }}
                                                        >
                                                            <CheckCheck size={15} />
                                                        </button>
                                                    )}
                                                    <button
                                                        className="modern-feed-action-btn"
                                                        data-tooltip="Refresh Feed"
                                                        aria-label="Refresh Feed"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            onRefreshFeed(feed.id);
                                                        }}
                                                    >
                                                        <RefreshCw size={15} />
                                                    </button>
                                                    {onUpdateFeed && (
                                                        <button
                                                            className="modern-feed-action-btn"
                                                            data-tooltip="Feed Settings"
                                                            aria-label="Feed Settings"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setSettingsFeed(feed);
                                                            }}
                                                        >
                                                            <SlidersHorizontal size={15} />
                                                        </button>
                                                    )}
                                                    <button
                                                        className="modern-feed-action-btn delete"
                                                        data-tooltip="Unsubscribe"
                                                        aria-label="Unsubscribe"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            if (confirm(`Are you sure you want to unsubscribe from ${feed.title}?`)) {
                                                                onRemoveFeed(feed.id);
                                                            }
                                                        }}
                                                    >
                                                        <Trash2 size={15} />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    ) : (
                        <>
                            <section className={`carousel-section ${stripCollapsed ? 'collapsed' : ''}`}>
                                <div className="carousel-header">
                                    <div className="carousel-header-title">
                                        {activeSection === 'feeds' && activeFeedId && (
                                            <button
                                                className="carousel-back-btn"
                                                onClick={() => navigateSection('feeds', null)}
                                                title="Back to feeds"
                                            >
                                                <ArrowLeft size={16} />
                                            </button>
                                        )}
                                        <h2>
                                            {activeSection === 'home' && (searchQuery.trim() ? 'Search Results' : 'Latest Articles')}
                                            {activeSection === 'saved' && 'Saved Articles'}
                                            {activeSection === 'read' && 'Read Articles'}
                                            {activeSection === 'feeds' && activeFeedId && (activeFeed ? cleanTextFast(activeFeed.title) || activeFeed.title : 'Feed Articles')}
                                        </h2>
                                        <span className="modern-feed-count">{carouselPool.length}</span>
                                        {activeSection === 'feeds' && activeFeedId && onOpenSourceDailyNewsreel && (
                                            <button
                                                className="source-newsreel-pill"
                                                onClick={() => onOpenSourceDailyNewsreel(activeFeedId)}
                                                title="Daily Newsreel for this source"
                                            >
                                                <Newspaper size={13} />
                                                <span>Newsreel</span>
                                            </button>
                                        )}
                                    </div>

                                    <div className="carousel-controls">
                                        {supportsUnreadToggle && (
                                            <div className="carousel-filter-pills" role="group" aria-label="Filter articles">
                                                <button
                                                    className={articleFilter === 'unread' ? 'active' : ''}
                                                    onClick={() => setArticleFilter('unread')}
                                                >
                                                    Unread
                                                </button>
                                                <button
                                                    className={articleFilter === 'all' ? 'active' : ''}
                                                    onClick={() => setArticleFilter('all')}
                                                >
                                                    All
                                                </button>
                                            </div>
                                        )}

                                        <button
                                            className="carousel-collapse-btn"
                                            onClick={() => setStripCollapsed(prev => !prev)}
                                            title={stripCollapsed ? 'Show article strip' : 'Collapse article strip'}
                                            aria-label={stripCollapsed ? 'Show article strip' : 'Collapse article strip'}
                                        >
                                            {stripCollapsed ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
                                        </button>

                                        <div className="carousel-nav">
                                            <button
                                                onClick={() => scrollCarousel('left')}
                                                disabled={prevDisabled}
                                                title={stripCollapsed ? 'Previous article (k)' : 'Scroll left'}
                                                aria-label={stripCollapsed ? 'Previous article' : 'Scroll left'}
                                            >
                                                <ChevronLeft size={18} />
                                            </button>
                                            <button
                                                onClick={() => scrollCarousel('right')}
                                                disabled={nextDisabled}
                                                title={stripCollapsed ? 'Next article (j)' : 'Scroll right'}
                                                aria-label={stripCollapsed ? 'Next article' : 'Scroll right'}
                                            >
                                                <ChevronRight size={18} />
                                            </button>
                                        </div>
                                    </div>
                                </div>

                                {!stripCollapsed && (
                                    carouselArticles.length === 0 && emptyState ? (
                                        <div className="modern-empty-strip">
                                            <div className="modern-empty-strip-info">
                                                <span className="modern-empty-strip-icon">{emptyState.icon}</span>
                                                <div>
                                                    <div className="modern-empty-strip-title">{emptyState.title}</div>
                                                    <div className="modern-empty-strip-desc">{emptyState.description}</div>
                                                </div>
                                            </div>
                                            <div className="modern-empty-actions">{emptyState.actions}</div>
                                        </div>
                                    ) : (
                                        <div
                                            className="carousel-container"
                                            ref={carouselRef}
                                            onScroll={updateCarouselScrollState}
                                        >
                                            {carouselArticles.map((article) => {
                                                const image = getArticleImage(article);
                                                const iconUrl = getFeedIcon(article);
                                                const iconKey = article.feedId || article.id;
                                                const isSelected = featuredArticle?.id === article.id;
                                                const relDate = formatRelativeDate(article.pubDate);
                                                const title = article.cleanTitle || cleanTextFast(article.title) || article.title;

                                                return (
                                                    <div
                                                        key={article.id}
                                                        data-article-id={article.id}
                                                        className={`carousel-card ${isSelected ? 'selected' : ''} ${!article.isRead ? 'unread' : ''}`}
                                                        onClick={() => onSelectArticle(article)}
                                                    >
                                                        <div className="card-image">
                                                            {image ? (
                                                                <img
                                                                    src={image}
                                                                    alt=""
                                                                    loading="lazy"
                                                                    onError={() => markImageFailed(article.id)}
                                                                />
                                                            ) : (
                                                                <div className="card-image-placeholder">
                                                                    {iconUrl ? (
                                                                        <img
                                                                            src={iconUrl}
                                                                            alt=""
                                                                            onError={() => markIconFailed(iconKey)}
                                                                        />
                                                                    ) : (
                                                                        <Newspaper size={28} />
                                                                    )}
                                                                </div>
                                                            )}

                                                            <div className="card-badges">
                                                                {!article.isRead && (
                                                                    <span className="card-badge unread-dot" title="Unread" />
                                                                )}
                                                                {article.isSaved && (
                                                                    <span className="card-badge saved" title="Saved">
                                                                        <Star size={11} fill="currentColor" />
                                                                    </span>
                                                                )}
                                                                {article.mediaType === 'audio' && (
                                                                    <span className="card-badge media" title="Audio Podcast">
                                                                        <Headphones size={11} />
                                                                    </span>
                                                                )}
                                                                {article.mediaType === 'video' && (
                                                                    <span className="card-badge media" title="Video">
                                                                        <Video size={11} />
                                                                    </span>
                                                                )}
                                                                {article.isWebSource && (
                                                                    <span className="card-badge media" title="Web Source">
                                                                        <Globe size={11} />
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <div className="card-content">
                                                            <h3>{title}</h3>
                                                            <div className="card-meta">
                                                                <span className="card-source">
                                                                    {article.feedTitle || 'Unknown Source'}
                                                                </span>
                                                                {relDate && (
                                                                    <span className="card-date">{relDate}</span>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </div>
                                                );
                                            })}

                                            {hasMoreArticles && (
                                                <button
                                                    className="carousel-load-more"
                                                    onClick={() => setVisibleCount(prev => prev + PAGE_SIZE)}
                                                >
                                                    <Plus size={20} />
                                                    <span>
                                                        +{Math.min(PAGE_SIZE, carouselPool.length - visibleCount)} more
                                                    </span>
                                                    <small>{carouselPool.length - visibleCount} remaining</small>
                                                </button>
                                            )}
                                        </div>
                                    )
                                )}
                            </section>

                            {featuredArticle ? (
                                <div
                                    ref={embeddedViewRef}
                                    className={`embedded-article-view ${isBrowserViewActive ? 'browser-mode-host' : ''}`}
                                >
                                    <ArticleView
                                        article={featuredArticle}
                                        feed={feedById.get(featuredArticle.feedId)}
                                        feeds={feeds}
                                        settings={settings}
                                        allArticles={articles}
                                        onClose={() => { }}
                                        onDelete={(id) => {
                                            const article = articles.find(a => a.id === id);
                                            if (article) onDeleteArticle(article);
                                        }}
                                        onToggleSaved={(id) => {
                                            const article = articles.find(a => a.id === id);
                                            if (article) onToggleSaved(article);
                                        }}
                                        onSelectArticle={onSelectArticle}
                                        onViewModeChange={handleArticleViewModeChange}
                                        onWebViewScrollFold={handleWebViewScrollFold}
                                    />
                                </div>
                            ) : (
                                feeds.length > 0 && emptyState && (
                                    <div className="modern-empty-state">
                                        <div className="modern-empty-icon">{emptyState.icon}</div>
                                        <h3>{emptyState.title}</h3>
                                        <p>{emptyState.description}</p>
                                        <div className="modern-empty-actions">{emptyState.actions}</div>
                                    </div>
                                )
                            )}
                        </>
                    )}
                </div>
                )}
            </div>

            {showDiscovery && (
                <FeedDiscovery
                    currentFeeds={feeds}
                    settings={settings}
                    onClose={() => setShowDiscovery(false)}
                    onAddFeed={onAddFeed}
                />
            )}

            {settingsFeed && onUpdateFeed && (
                <FeedSettingsModal
                    feed={settingsFeed}
                    onClose={() => setSettingsFeed(null)}
                    onSave={onUpdateFeed}
                />
            )}

            {isAddingFeed && createPortal(
                <div className="modern-modal-overlay" onClick={() => setIsAddingFeed(false)}>
                    <div className="modern-modal-card" onClick={e => e.stopPropagation()}>
                        <div className="modern-modal-header">
                            <h2>Add Feed</h2>
                            <button
                                className="modern-modal-close"
                                onClick={() => setIsAddingFeed(false)}
                                aria-label="Close"
                            >
                                <X size={18} />
                            </button>
                        </div>
                        <form onSubmit={handleAddFeedSubmit} className="modern-modal-form">
                            <input
                                type="url"
                                placeholder="RSS URL or Apple/Spotify Podcast link..."
                                value={newFeedUrl}
                                onChange={(e) => setNewFeedUrl(e.target.value)}
                                autoFocus
                                className="modern-modal-input"
                            />
                            <div className="modern-modal-actions">
                                <button
                                    type="button"
                                    className="modern-cta-btn"
                                    onClick={() => setIsAddingFeed(false)}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="modern-cta-btn primary"
                                >
                                    <Plus size={15} />
                                    <span>Add Feed</span>
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
}
