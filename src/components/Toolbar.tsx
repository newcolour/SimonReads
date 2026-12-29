import { Settings, RefreshCw, X, Download, Newspaper, Trash2, BarChart3, Activity, Sparkles, BookOpen, Gauge, Volume2, Square } from 'lucide-react';
import { useState, useEffect, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { AppSettings, Feed, Article, EdgeVoiceInfo } from '../types';
import { exportToOPML, exportToJSON, downloadFile } from '../exportService';
import PersonalitySelector from './PersonalitySelector';
import { safeFetch } from '../utils/fetchUtils';
import { applyFontSettings } from '../utils/fontUtils';
import { SUPPORTED_LANGUAGES, getLanguageConfig, EDGE_VOICE_PREVIEW_SAMPLES, resolveEdgeVoice } from '../utils/languageUtils';
import { TTSService } from '../services/ttsService';
import './Toolbar.css';

const HelpSection = lazy(() => import('./HelpSection'));
const KeywordAlerts = lazy(() => import('./KeywordAlerts'));
const ReadingStatsView = lazy(() => import('./ReadingStats'));
const FeedHealth = lazy(() => import('./FeedHealth'));
import packageJson from '../../package.json';

const FONTS = [
    { value: 'system-ui', label: 'System Default' },
    { value: 'Inter', label: 'Inter (Sans-serif)' },
    { value: 'Merriweather', label: 'Merriweather (Serif)' },
    { value: 'Georgia', label: 'Georgia (Serif)' }
];

const REFRESH_INTERVALS: { value: number; label: string }[] = [
    { value: 0, label: 'Disabled' },
    { value: 1, label: 'Every 1 minute' },
    { value: 5, label: 'Every 5 minutes' },
    { value: 10, label: 'Every 10 minutes' },
    { value: 15, label: 'Every 15 minutes' },
    { value: 30, label: 'Every 30 minutes' },
    { value: 60, label: 'Every hour' },
];

const TIME_HORIZONS: { value: number; label: string }[] = [
    { value: 1, label: 'Last Hour' },
    { value: 4, label: 'Last 4 Hours' },
    { value: 12, label: 'Last 12 Hours' },
    { value: 24, label: 'Today (24 Hours)' },
];


interface ToolbarProps {
    onRefresh: () => void;
    isRefreshing: boolean;
    settings: AppSettings;
    onSettingsChange: (settings: AppSettings) => void;
    feeds: Feed[];
    onOpenNewsreel?: () => void;
    onOpenDailyNewsreel?: () => void;
    selectedCount?: number;
    onClearAllData: () => void;
    onImportOPML: (file: File) => void;
    articles: Article[];
    onShowTutorial?: () => void;
    hideButtons?: boolean;
    setOpenSettingsRef?: (fn: () => void) => void;
    onOpenAskLibrary?: () => void;
    onOpenDriveMode?: () => void;
}

export default function Toolbar({ onRefresh, isRefreshing, settings, onSettingsChange, feeds, onOpenNewsreel, onOpenDailyNewsreel, selectedCount = 0, onClearAllData, onImportOPML, articles, onShowTutorial, hideButtons, setOpenSettingsRef, onOpenAskLibrary, onOpenDriveMode }: ToolbarProps) {
    const [showSettings, setShowSettings] = useState(false);
    const [tempSettings, setTempSettings] = useState(settings);
    const [activeTab, setActiveTab] = useState<'general' | 'appearance' | 'personality' | 'ai' | 'email' | 'about' | 'help'>('general');
    const [geminiModels, setGeminiModels] = useState<string[]>([]);
    const [openaiModels, setOpenaiModels] = useState<string[]>([]);
    const [claudeModels, setClaudeModels] = useState<string[]>([]);
    const [ollamaModels, setOllamaModels] = useState<string[]>([]);
    const [isLoadingModels, setIsLoadingModels] = useState(false);
    // Newsreel-specific model lists
    const [newsreelGeminiModels, setNewsreelGeminiModels] = useState<string[]>([]);
    const [newsreelOpenaiModels, setNewsreelOpenaiModels] = useState<string[]>([]);
    const [newsreelClaudeModels, setNewsreelClaudeModels] = useState<string[]>([]);
    const [newsreelOllamaModels, setNewsreelOllamaModels] = useState<string[]>([]);
    const [isLoadingNewsreelModels, setIsLoadingNewsreelModels] = useState(false);
    const [edgeVoices, setEdgeVoices] = useState<EdgeVoiceInfo[]>([]);
    const [isLoadingEdgeVoices, setIsLoadingEdgeVoices] = useState(false);
    const [isPreviewingVoice, setIsPreviewingVoice] = useState(false);
    const [showReadingStats, setShowReadingStats] = useState(false);
    const [showFeedHealth, setShowFeedHealth] = useState(false);

    useEffect(() => {
        if (!showSettings || tempSettings.ttsProvider !== 'edge' || edgeVoices.length > 0 || isLoadingEdgeVoices) {
            return;
        }
        let cancelled = false;
        setIsLoadingEdgeVoices(true);
        TTSService.getEdgeVoices()
            .then((voices) => {
                if (!cancelled) setEdgeVoices(voices);
            })
            .catch((err) => {
                console.warn('Failed to load Edge voices:', err);
            })
            .finally(() => {
                if (!cancelled) setIsLoadingEdgeVoices(false);
            });
        return () => {
            cancelled = true;
        };
    }, [showSettings, tempSettings.ttsProvider, edgeVoices.length, isLoadingEdgeVoices]);

    // Expose the openSettings function to parent
    const openSettings = () => {
        const harmonizedLang = getLanguageConfig(
            settings.podcastLanguage || settings.summaryLanguage || settings.readAloudLanguage || 'English'
        );
        setTempSettings({
            ...settings,
            summaryLanguage: harmonizedLang.name,
            podcastLanguage: harmonizedLang.name,
            readAloudLanguage: harmonizedLang.code,
        });
        setShowSettings(true);
    };

    const handleHarmonizedLanguageChange = (langOrCode: string) => {
        const cfg = getLanguageConfig(langOrCode);
        setTempSettings(prev => {
            const currentVoice = prev.edgeVoice;
            const shouldResetVoice = Boolean(
                currentVoice &&
                currentVoice !== 'auto' &&
                !currentVoice.includes('Multilingual') &&
                currentVoice.split('-')[0].toLowerCase() !== cfg.code.toLowerCase()
            );
            return {
                ...prev,
                summaryLanguage: cfg.name,
                podcastLanguage: cfg.name,
                readAloudLanguage: cfg.code,
                edgeVoice: shouldResetVoice ? 'auto' : currentVoice,
            };
        });
    };

    const handlePreviewEdgeVoice = async () => {
        if (isPreviewingVoice) {
            await TTSService.stopCurrent();
            setIsPreviewingVoice(false);
            return;
        }
        const activeLang = getLanguageConfig(
            tempSettings.readAloudLanguage || tempSettings.podcastLanguage || tempSettings.summaryLanguage
        );
        const sampleText = EDGE_VOICE_PREVIEW_SAMPLES[activeLang.code] || EDGE_VOICE_PREVIEW_SAMPLES.en;
        const resolvedVoice = resolveEdgeVoice(
            activeLang.code,
            tempSettings.edgeVoice,
            tempSettings.edgeVoiceGender
        );
        setIsPreviewingVoice(true);
        try {
            await TTSService.speak({
                text: sampleText,
                language: activeLang.code,
                ttsProvider: 'edge',
                voice: resolvedVoice,
                edgeVoiceGender: tempSettings.edgeVoiceGender,
                edgePitch: resolvedVoice.includes('Multilingual') ? '+0Hz' : (tempSettings.edgePitch || '+0Hz'),
                edgeRate: tempSettings.edgeRate ?? 1.0,
                onEnd: () => setIsPreviewingVoice(false),
                onError: () => setIsPreviewingVoice(false),
            });
        } catch (err) {
            console.warn('Edge voice preview failed:', err);
            setIsPreviewingVoice(false);
        }
    };

    const handleCloseSettings = () => {
        if (isPreviewingVoice) {
            TTSService.stopCurrent();
            setIsPreviewingVoice(false);
        }
        // Restore theme to original settings (undo preview)
        let originalTheme = settings.theme;
        if (settings.theme === 'system') {
            const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
            originalTheme = isDark ? 'dark' : 'light';
        }
        document.documentElement.setAttribute('data-theme', originalTheme);
        // Restore font settings (undo preview)
        applyFontSettings(settings.font, settings.fontSize);
        setShowSettings(false);
    };

    // Call setOpenSettingsRef once on mount to pass the function up
    useEffect(() => {
        if (setOpenSettingsRef) {
            setOpenSettingsRef(openSettings);
        }
    }, [setOpenSettingsRef]);

    const fetchModels = async (provider: 'gemini' | 'openai' | 'claude' | 'ollama') => {
        setIsLoadingModels(true);
        const ipcRenderer = (window as any).ipcRenderer;

        try {
            let models: string[] = [];

            if (provider === 'gemini' && tempSettings.geminiApiKey) {
                if (ipcRenderer) {
                    models = await ipcRenderer.invoke('fetch-gemini-models', tempSettings.geminiApiKey);
                } else {
                    // Direct fetch for Android/mobile
                    const response = await safeFetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${tempSettings.geminiApiKey}`);
                    if (!response.ok) throw new Error('Failed to fetch Gemini models');
                    const data = await response.json();
                    models = data.models
                        .filter((m: any) => m.supportedGenerationMethods?.includes('generateContent'))
                        .map((m: any) => m.name.replace('models/', ''));
                }
                setGeminiModels(models);
                if (models.length > 0 && (!tempSettings.geminiModel || !models.includes(tempSettings.geminiModel))) {
                    setTempSettings(prev => ({ ...prev, geminiModel: models[0] }));
                }
            } else if (provider === 'openai' && tempSettings.openaiApiKey) {
                if (ipcRenderer) {
                    models = await ipcRenderer.invoke('fetch-openai-models', tempSettings.openaiApiKey);
                } else {
                    // Direct fetch for Android/mobile
                    const response = await safeFetch('https://api.openai.com/v1/models', {
                        headers: { 'Authorization': `Bearer ${tempSettings.openaiApiKey}` }
                    });
                    if (!response.ok) throw new Error('Failed to fetch OpenAI models');
                    const data = await response.json();
                    models = data.data
                        .filter((m: any) => m.id.includes('gpt'))
                        .map((m: any) => m.id)
                        .sort();
                }
                setOpenaiModels(models);
                if (models.length > 0 && (!tempSettings.openaiModel || !models.includes(tempSettings.openaiModel))) {
                    setTempSettings(prev => ({ ...prev, openaiModel: models[0] }));
                }
            } else if (provider === 'claude' && tempSettings.claudeApiKey) {
                if (ipcRenderer) {
                    models = await ipcRenderer.invoke('fetch-claude-models', tempSettings.claudeApiKey);
                } else {
                    // Anthropic's API may have CORS issues from browser, provide static list
                    // The API endpoint doesn't support browser CORS
                    models = [
                        'claude-3-5-sonnet-20241022',
                        'claude-3-5-haiku-20241022',
                        'claude-3-opus-20240229',
                        'claude-3-sonnet-20240229',
                        'claude-3-haiku-20240307'
                    ];
                }
                setClaudeModels(models);
                if (models.length > 0 && (!tempSettings.claudeModel || !models.includes(tempSettings.claudeModel))) {
                    setTempSettings(prev => ({ ...prev, claudeModel: models[0] }));
                }
            } else if (provider === 'ollama') {
                // Fetch from local Ollama instance
                const baseUrl = tempSettings.ollamaUrl || 'http://localhost:11434';
                const cleanUrl = baseUrl.replace(/\/$/, '');
                try {
                    const response = await safeFetch(`${cleanUrl}/api/tags`);
                    if (!response.ok) throw new Error('Failed to fetch Ollama models');
                    const data = await response.json();
                    // Data format: { models: [ { name: "llama3:latest", ... } ] }
                    models = data.models.map((m: any) => m.name);
                    setOllamaModels(models);
                    if (models.length > 0 && (!tempSettings.ollamaModel || !models.includes(tempSettings.ollamaModel))) {
                        setTempSettings(prev => ({ ...prev, ollamaModel: models[0] }));
                    }
                } catch (e) {
                    console.error('Ollama fetch error:', e);
                    throw new Error('Failed to connect to Ollama. Make sure it is running and accessible (check CORS settings if needed).');
                }
            }
        } catch (error) {
            console.error('Failed to fetch models:', error);
            alert('Failed to fetch models. Please check your API key.');
        } finally {
            setIsLoadingModels(false);
        }
    };

    // Fetch models for newsreel-specific AI settings
    const fetchNewsreelModels = async (provider: 'gemini' | 'openai' | 'claude' | 'ollama') => {
        setIsLoadingNewsreelModels(true);
        const ipcRenderer = (window as any).ipcRenderer;

        try {
            let models: string[] = [];
            const apiKey = provider === 'gemini' ? (tempSettings.newsreelGeminiApiKey || tempSettings.geminiApiKey)
                : provider === 'openai' ? (tempSettings.newsreelOpenaiApiKey || tempSettings.openaiApiKey)
                    : provider === 'claude' ? (tempSettings.newsreelClaudeApiKey || tempSettings.claudeApiKey)
                        : '';

            if (provider === 'gemini' && apiKey) {
                if (ipcRenderer) {
                    models = await ipcRenderer.invoke('fetch-gemini-models', apiKey);
                } else {
                    const response = await safeFetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`);
                    if (!response.ok) throw new Error('Failed to fetch Gemini models');
                    const data = await response.json();
                    models = data.models
                        .filter((m: any) => m.supportedGenerationMethods?.includes('generateContent'))
                        .map((m: any) => m.name.replace('models/', ''));
                }
                setNewsreelGeminiModels(models);
                if (models.length > 0 && !tempSettings.newsreelGeminiModel) {
                    setTempSettings(prev => ({ ...prev, newsreelGeminiModel: models[0] }));
                }
            } else if (provider === 'openai' && apiKey) {
                if (ipcRenderer) {
                    models = await ipcRenderer.invoke('fetch-openai-models', apiKey);
                } else {
                    const response = await safeFetch('https://api.openai.com/v1/models', {
                        headers: { 'Authorization': `Bearer ${apiKey}` }
                    });
                    if (!response.ok) throw new Error('Failed to fetch OpenAI models');
                    const data = await response.json();
                    models = data.data
                        .filter((m: any) => m.id.includes('gpt'))
                        .map((m: any) => m.id)
                        .sort();
                }
                setNewsreelOpenaiModels(models);
                if (models.length > 0 && !tempSettings.newsreelOpenaiModel) {
                    setTempSettings(prev => ({ ...prev, newsreelOpenaiModel: models[0] }));
                }
            } else if (provider === 'claude') {
                // Static list for Claude (CORS issues)
                models = [
                    'claude-3-5-sonnet-20241022',
                    'claude-3-5-haiku-20241022',
                    'claude-3-opus-20240229',
                    'claude-3-sonnet-20240229',
                    'claude-3-haiku-20240307'
                ];
                setNewsreelClaudeModels(models);
                if (models.length > 0 && !tempSettings.newsreelClaudeModel) {
                    setTempSettings(prev => ({ ...prev, newsreelClaudeModel: models[0] }));
                }
            } else if (provider === 'ollama') {
                const baseUrl = tempSettings.newsreelOllamaUrl || tempSettings.ollamaUrl || 'http://localhost:11434';
                const cleanUrl = baseUrl.replace(/\/$/, '');
                const response = await safeFetch(`${cleanUrl}/api/tags`);
                if (!response.ok) throw new Error('Failed to fetch Ollama models');
                const data = await response.json();
                models = data.models.map((m: any) => m.name);
                setNewsreelOllamaModels(models);
                if (models.length > 0 && !tempSettings.newsreelOllamaModel) {
                    setTempSettings(prev => ({ ...prev, newsreelOllamaModel: models[0] }));
                }
            }
        } catch (error) {
            console.error('Failed to fetch newsreel models:', error);
            alert('Failed to fetch models. Please check your API key or Ollama connection.');
        } finally {
            setIsLoadingNewsreelModels(false);
        }
    };

    const handleTestEmail = async () => {
        const emailSettings = {
            enabled: tempSettings.emailEnabled,
            smtpHost: tempSettings.emailSmtpHost,
            smtpPort: tempSettings.emailSmtpPort,
            smtpSecure: tempSettings.emailSmtpSecure,
            smtpUser: tempSettings.emailSmtpUser,
            smtpPassword: tempSettings.emailSmtpPassword,
            fromEmail: tempSettings.emailFrom,
            toEmail: tempSettings.emailTo,
            sendTime: tempSettings.emailSendTime,
            timeHorizon: tempSettings.emailTimeHorizon
        };

        // Validate required fields
        if (!emailSettings.smtpHost) {
            alert('❌ Please enter SMTP Host\n\nFor Gmail: smtp.gmail.com\nFor Outlook: smtp-mail.outlook.com');
            return;
        }
        if (!emailSettings.smtpUser) {
            alert('❌ Please enter SMTP Username (your email address)');
            return;
        }
        if (!emailSettings.smtpPassword) {
            alert('❌ Please enter SMTP Password (or App Password for Gmail)');
            return;
        }

        try {
            console.log('🔍 Testing email connection...');
            console.log('Settings:', emailSettings);

            const ipcRenderer = (window as any).ipcRenderer;
            if (!ipcRenderer) {
                console.error('❌ ipcRenderer not available');
                alert('❌ Electron IPC not available');
                return;
            }

            console.log('📤 Invoking test-email-connection...');
            const result = await ipcRenderer.invoke('test-email-connection', emailSettings);
            console.log('📥 Result received:', JSON.stringify(result, null, 2));
            console.log('Result type:', typeof result);
            console.log('Result.success:', result?.success);
            console.log('Result.error:', result?.error);
            if (result?.success) {
                alert('✅ Email connection successful!');
            } else {
                alert(`❌ Connection failed: ${result?.error || 'Unknown error'}`);
            }
        } catch (error) {
            console.error('❌ Exception during email test:', error);
            alert(`❌ Error: ${error instanceof Error ? error.message : String(error)}`);
        }
    };

    const handleSendTestNewsreel = async () => {
        if (!confirm('This will generate and send a newsreel email to your address. Continue?')) return;

        const allArticles = articles.sort((a, b) => {
            return new Date(b.pubDate || '').getTime() - new Date(a.pubDate || '').getTime();
        });

        const emailSettings = {
            enabled: tempSettings.emailEnabled,
            smtpHost: tempSettings.emailSmtpHost,
            smtpPort: tempSettings.emailSmtpPort,
            smtpSecure: tempSettings.emailSmtpSecure,
            smtpUser: tempSettings.emailSmtpUser,
            smtpPassword: tempSettings.emailSmtpPassword,
            fromEmail: tempSettings.emailFrom,
            toEmail: tempSettings.emailTo,
            sendTime: tempSettings.emailSendTime,
            timeHorizon: tempSettings.emailTimeHorizon
        };

        try {
            const result = await (window as any).ipcRenderer?.invoke('send-daily-email', {
                articles: allArticles,
                emailSettings,
                appSettings: tempSettings
            });

            if (result?.success) {
                alert('✅ Test email sent successfully!');
            } else {
                alert(`❌ Failed to send email: ${result?.error || 'Unknown error'}`);
            }
        } catch (error) {
            alert(`❌ Error: ${error instanceof Error ? error.message : String(error)}`);
        }
    };
    const handleExportOPML = () => {
        const opml = exportToOPML(feeds);
        downloadFile(opml, 'simonreads_feeds.opml', 'text/xml');
    };

    const handleExportJSON = () => {
        const json = exportToJSON(feeds);
        downloadFile(json, 'simonreads_feeds.json', 'application/json');
    };

    const handleExportEpub = async () => {
        try {
            const { downloadArticlesAsEpub } = await import('../services/epubService');
            const targetArticles = articles.filter(a => !a.isRead).length > 0
                ? articles.filter(a => !a.isRead)
                : articles;
            await downloadArticlesAsEpub(targetArticles.slice(0, 50), 'SimonReads_Weekend_Edition');
        } catch (e: any) {
            alert('Failed to export EPUB: ' + (e?.message || e));
        }
    };

    const handleImportClick = () => {
        const input = document.createElement('input');
        input.type = 'file';
        // Use broader accept types for better Android compatibility
        // Android WebViews sometimes don't recognize .opml extension
        input.accept = '.opml,.xml,text/xml,application/xml,text/x-opml,application/x-opml,*/*';
        input.onchange = (e) => {
            const file = (e.target as HTMLInputElement).files?.[0];
            if (file) {
                // Validate file extension or content
                const fileName = file.name.toLowerCase();
                if (fileName.endsWith('.opml') || fileName.endsWith('.xml')) {
                    onImportOPML(file);
                    setShowSettings(false);
                } else {
                    // Check if it might still be an OPML file by reading content
                    const reader = new FileReader();
                    reader.onload = (event) => {
                        const content = event.target?.result as string;
                        if (content && (content.includes('<opml') || content.includes('<outline'))) {
                            onImportOPML(file);
                            setShowSettings(false);
                        } else {
                            alert('Please select a valid OPML or XML file containing RSS feeds.');
                        }
                    };
                    reader.onerror = () => {
                        alert('Failed to read the file. Please try again.');
                    };
                    reader.readAsText(file.slice(0, 1024)); // Read first 1KB to check
                }
            }
        };
        input.click();
    };

    const handleExportSettings = () => {
        const settingsExport = {
            version: packageJson.version,
            exportDate: new Date().toISOString(),
            settings: tempSettings
        };
        const json = JSON.stringify(settingsExport, null, 2);
        downloadFile(json, `simonreads_settings_${new Date().toISOString().split('T')[0]}.json`, 'application/json');
    };

    const handleImportSettings = () => {
        const input = document.createElement('input');
        input.type = 'file';
        // Use broader accept types for better Android compatibility
        input.accept = '.json,application/json,text/plain,*/*';
        input.onchange = async (e) => {
            const file = (e.target as HTMLInputElement).files?.[0];
            if (!file) return;

            try {
                const text = await file.text();
                const imported = JSON.parse(text);

                // Validate the import
                if (!imported.settings) {
                    alert('❌ Invalid settings file. Please select a valid SimonReads settings export.');
                    return;
                }

                // Confirm before importing
                const message = `Import settings from ${imported.exportDate ? new Date(imported.exportDate).toLocaleDateString() : 'unknown date'}?\n\nThis will replace your current settings including API keys and preferences.`;
                if (!confirm(message)) return;

                // Update temp settings
                setTempSettings(imported.settings);
                alert('✅ Settings imported successfully! Click "Save" to apply them.');
            } catch (error) {
                console.error('Failed to import settings:', error);
                alert('❌ Failed to import settings. Please check that the file is a valid JSON export.');
            }
        };
        input.click();
    };

    const modal = showSettings && (
        <div className="modal-overlay" onClick={handleCloseSettings}>
            <div className="modal-content" onClick={e => e.stopPropagation()}>
                <div className="modal-header">
                    <h2>Settings</h2>
                    <button className="close-btn" onClick={handleCloseSettings}>
                        <X size={20} />
                    </button>
                </div>

                <div className="settings-tabs">
                    <button
                        className={`tab-btn ${activeTab === 'general' ? 'active' : ''}`}
                        onClick={() => setActiveTab('general')}
                    >
                        General
                    </button>
                    <button
                        className={`tab-btn ${activeTab === 'appearance' ? 'active' : ''}`}
                        onClick={() => setActiveTab('appearance')}
                    >
                        Appearance
                    </button>
                    <button
                        className={`tab-btn ${activeTab === 'personality' ? 'active' : ''}`}
                        onClick={() => setActiveTab('personality')}
                    >
                        Personality
                    </button>
                    <button
                        className={`tab-btn ${activeTab === 'ai' ? 'active' : ''}`}
                        onClick={() => setActiveTab('ai')}
                    >
                        AI
                    </button>
                    <button
                        className={`tab-btn ${activeTab === 'help' ? 'active' : ''}`}
                        onClick={() => setActiveTab('help')}
                    >
                        Help
                    </button>
                    {/* Email tab hidden - feature temporarily disabled */}
                    {false && (window as any).ipcRenderer && (
                        <button
                            className={`tab-btn ${activeTab === 'email' ? 'active' : ''}`}
                            onClick={() => setActiveTab('email')}
                        >
                            Email
                        </button>
                    )}
                    <button
                        className={`tab-btn ${activeTab === 'about' ? 'active' : ''}`}
                        onClick={() => setActiveTab('about')}
                    >
                        About
                    </button>
                </div>

                <div className="modal-body">
                    {activeTab === 'general' && (
                        <>
                            <div className="setting-group">
                                <label>Auto-refresh</label>
                                <select
                                    value={tempSettings.autoRefreshInterval}
                                    onChange={e => setTempSettings({ ...tempSettings, autoRefreshInterval: Number(e.target.value) as any })}
                                >
                                    {REFRESH_INTERVALS.map(interval => (
                                        <option key={interval.value} value={interval.value}>{interval.label}</option>
                                    ))}
                                </select>
                            </div>

                            <div className="setting-group">
                                <label>Keep read articles for</label>
                                <select
                                    value={tempSettings.retentionPeriod ?? 30}
                                    onChange={e => setTempSettings({ ...tempSettings, retentionPeriod: Number(e.target.value) as any })}
                                >
                                    <option value={7}>1 Week</option>
                                    <option value={14}>2 Weeks</option>
                                    <option value={30}>1 Month</option>
                                    <option value={90}>3 Months</option>
                                    <option value={365}>1 Year</option>
                                    <option value={-1}>Forever</option>
                                </select>
                            </div>

                            <div className="setting-divider"></div>

                            <div className="setting-group">
                                <label>Feeds Import / Export</label>
                                <div className="export-buttons">
                                    <button className="btn-secondary" onClick={handleImportClick}>
                                        <Download size={14} style={{ transform: 'rotate(180deg)' }} /> Import OPML
                                    </button>
                                    <button className="btn-secondary" onClick={handleExportOPML}>
                                        <Download size={14} /> Export OPML
                                    </button>
                                    <button className="btn-secondary" onClick={handleExportJSON}>
                                        <Download size={14} /> Export JSON
                                    </button>
                                    <button className="btn-secondary" onClick={handleExportEpub} title="Export unread articles as an eBook for Kindle / e-reader">
                                        <BookOpen size={14} /> Export EPUB (.epub)
                                    </button>
                                </div>
                            </div>

                            <div className="setting-group">
                                <label>App Settings Import / Export</label>
                                <div className="export-buttons">
                                    <button className="btn-secondary" onClick={handleImportSettings}>
                                        <Download size={14} style={{ transform: 'rotate(180deg)' }} /> Import Settings
                                    </button>
                                    <button className="btn-secondary" onClick={handleExportSettings}>
                                        <Download size={14} /> Export Settings
                                    </button>
                                </div>
                                <p className="setting-hint">Export/import all settings including API keys, themes, and preferences. Use this to transfer your configuration between devices.</p>
                            </div>

                            <div className="setting-divider"></div>

                            <Suspense fallback={<div style={{ padding: '16px', color: 'var(--text-secondary)' }}>Loading...</div>}>
                                <KeywordAlerts />
                            </Suspense>

                            <div className="setting-divider"></div>

                            <div className="setting-group">
                                <label>Danger Zone</label>
                                <button
                                    className="btn-danger"
                                    onClick={() => {
                                        if (window.confirm('⚠️ WARNING: This will permanently delete ALL feeds, articles, and settings. This action cannot be undone. Are you sure you want to continue?')) {
                                            onClearAllData();
                                            setShowSettings(false);
                                        }
                                    }}
                                >
                                    <Trash2 size={14} />
                                    Clear All Data
                                </button>
                                <p className="setting-hint" style={{ color: '#ef4444' }}>
                                    This will permanently delete all your feeds, articles, and settings.
                                </p>
                            </div>
                        </>
                    )}

                    {activeTab === 'appearance' && (
                        <>
                            <div className="setting-group">
                                <label>Theme</label>
                                <select
                                    value={tempSettings.theme}
                                    onChange={e => {
                                        const val = e.target.value as any;
                                        setTempSettings({ ...tempSettings, theme: val });
                                        // Live preview
                                        let previewTheme = val;
                                        if (val === 'system') {
                                            const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
                                            previewTheme = isDark ? 'dark' : 'light';
                                        }
                                        document.documentElement.setAttribute('data-theme', previewTheme);
                                    }}
                                >
                                    <option value="system">System</option>
                                    <option value="dark">Dark</option>
                                    <option value="light">Light</option>
                                    <option value="sepia">Sepia</option>
                                    <option value="black">Black (OLED)</option>
                                    <option value="nord">Nord</option>
                                    <option value="solarized-dark">Solarized Dark</option>
                                    <option value="dracula">Dracula</option>
                                    <option value="gruvbox">Gruvbox</option>
                                    <option value="tokyo-night">Tokyo Night</option>
                                    <option value="sorcerer">✨ Sorcerer</option>
                                    <option value="warm">☀️ Warm</option>
                                </select>
                            </div>
                            <div className="setting-group">
                                <label>Layout</label>
                                <select
                                    value={tempSettings.layout || 'classic'}
                                    onChange={e => setTempSettings({ ...tempSettings, layout: e.target.value as any })}
                                >
                                    <option value="classic">Classic (3-Column)</option>
                                    <option value="modern">Modern (Card-Based)</option>
                                </select>
                                <small style={{ color: 'var(--text-secondary)', marginTop: '4px' }}>
                                    Modern layout features a carousel view with featured articles
                                </small>
                            </div>
                            <div className="setting-group">
                                <label>Font</label>
                                <select
                                    value={tempSettings.font}
                                    onChange={e => {
                                        const val = e.target.value;
                                        setTempSettings({ ...tempSettings, font: val });
                                        applyFontSettings(val, tempSettings.fontSize);
                                    }}
                                >
                                    {FONTS.map(font => (
                                        <option key={font.value} value={font.value}>{font.label}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="setting-group">
                                <label>Font Size</label>
                                <select
                                    value={tempSettings.fontSize || 'medium'}
                                    onChange={e => {
                                        const val = e.target.value as any;
                                        setTempSettings({ ...tempSettings, fontSize: val });
                                        applyFontSettings(tempSettings.font, val);
                                    }}
                                >
                                    <option value="small">Small</option>
                                    <option value="medium">Medium</option>
                                    <option value="large">Large</option>
                                    <option value="xlarge">Extra Large</option>
                                </select>
                            </div>
                            <div className="setting-group">
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={tempSettings.usePublicationColors ?? true}
                                        onChange={e => setTempSettings({ ...tempSettings, usePublicationColors: e.target.checked })}
                                    />
                                    Use Publication Colors
                                </label>
                                <p className="setting-hint">Apply subtle brand colors from the original publication to the article view</p>
                            </div>
                        </>
                    )}

                    {activeTab === 'personality' && (
                        <PersonalitySelector
                            currentPersonality={tempSettings.readingPersonality}
                            autoSwitchEnabled={tempSettings.autoSwitchEnabled}
                            autoSwitchTrigger={tempSettings.autoSwitchTrigger}
                            personalitySchedule={tempSettings.personalitySchedule}
                            onPersonalityChange={(personality) => {
                                setTempSettings({ ...tempSettings, readingPersonality: personality });
                            }}
                            onAutoSwitchChange={(enabled, trigger) => {
                                setTempSettings({
                                    ...tempSettings,
                                    autoSwitchEnabled: enabled,
                                    autoSwitchTrigger: trigger
                                });
                            }}
                            onScheduleChange={(schedule) => {
                                setTempSettings({
                                    ...tempSettings,
                                    personalitySchedule: schedule
                                });
                            }}
                        />
                    )}

                    {activeTab === 'ai' && (
                        <>
                            <div className="setting-group">
                                <label>AI Provider</label>
                                <select
                                    value={tempSettings.aiProvider || 'gemini'}
                                    onChange={e => setTempSettings({ ...tempSettings, aiProvider: e.target.value as any })}
                                >
                                    <option value="gemini">Google Gemini (Free Tier Available)</option>
                                    <option value="openai">OpenAI (GPT-4o/mini)</option>
                                    <option value="claude">Anthropic Claude</option>
                                    <option value="ollama">Ollama (Local LLM)</option>
                                </select>
                            </div>

                            {(!tempSettings.aiProvider || tempSettings.aiProvider === 'gemini') && (
                                <>
                                    <div className="setting-group">
                                        <label>Gemini API Key</label>
                                        <input
                                            type="password"
                                            value={tempSettings.geminiApiKey || ''}
                                            onChange={e => setTempSettings({ ...tempSettings, geminiApiKey: e.target.value })}
                                            placeholder="Enter your Gemini API Key"
                                            className="api-key-input"
                                        />
                                        <p className="setting-hint">Required for AI Summaries. <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer">Get Key</a></p>
                                    </div>
                                    <div className="setting-group">
                                        <label>Gemini Model</label>
                                        <div style={{ display: 'flex', gap: '8px' }}>
                                            {geminiModels.length > 0 ? (
                                                <select
                                                    value={tempSettings.geminiModel || 'gemini-2.5-flash'}
                                                    onChange={e => setTempSettings({ ...tempSettings, geminiModel: e.target.value })}
                                                    className="api-key-input"
                                                    style={{ flex: 1 }}
                                                >
                                                    {geminiModels.map(model => (
                                                        <option key={model} value={model}>{model}</option>
                                                    ))}
                                                </select>
                                            ) : (
                                                <input
                                                    type="text"
                                                    value={tempSettings.geminiModel || 'gemini-2.5-flash'}
                                                    onChange={e => setTempSettings({ ...tempSettings, geminiModel: e.target.value })}
                                                    placeholder="e.g. gemini-2.5-flash"
                                                    className="api-key-input"
                                                    style={{ flex: 1 }}
                                                />
                                            )}
                                            <button
                                                className="icon-btn"
                                                onClick={() => fetchModels('gemini')}
                                                disabled={isLoadingModels || !tempSettings.geminiApiKey}
                                                title="Fetch available models"
                                                style={{ height: '38px', width: '38px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                            >
                                                <RefreshCw size={16} className={isLoadingModels ? 'spin' : ''} />
                                            </button>
                                        </div>
                                    </div>
                                </>
                            )}

                            {tempSettings.aiProvider === 'openai' && (
                                <>
                                    <div className="setting-group">
                                        <label>OpenAI API Key</label>
                                        <input
                                            type="password"
                                            value={tempSettings.openaiApiKey || ''}
                                            onChange={e => setTempSettings({ ...tempSettings, openaiApiKey: e.target.value })}
                                            placeholder="sk-..."
                                            className="api-key-input"
                                        />
                                        <p className="setting-hint"><a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">Get Key</a></p>
                                    </div>
                                    <div className="setting-group">
                                        <label>OpenAI Model</label>
                                        <div style={{ display: 'flex', gap: '8px' }}>
                                            {openaiModels.length > 0 ? (
                                                <select
                                                    value={tempSettings.openaiModel || 'gpt-4o-mini'}
                                                    onChange={e => setTempSettings({ ...tempSettings, openaiModel: e.target.value })}
                                                    className="api-key-input"
                                                    style={{ flex: 1 }}
                                                >
                                                    {openaiModels.map(model => (
                                                        <option key={model} value={model}>{model}</option>
                                                    ))}
                                                </select>
                                            ) : (
                                                <input
                                                    type="text"
                                                    value={tempSettings.openaiModel || 'gpt-4o-mini'}
                                                    onChange={e => setTempSettings({ ...tempSettings, openaiModel: e.target.value })}
                                                    placeholder="e.g. gpt-4o-mini"
                                                    className="api-key-input"
                                                    style={{ flex: 1 }}
                                                />
                                            )}
                                            <button
                                                className="icon-btn"
                                                onClick={() => fetchModels('openai')}
                                                disabled={isLoadingModels || !tempSettings.openaiApiKey}
                                                title="Fetch available models"
                                                style={{ height: '38px', width: '38px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                            >
                                                <RefreshCw size={16} className={isLoadingModels ? 'spin' : ''} />
                                            </button>
                                        </div>
                                    </div>
                                </>
                            )}

                            {tempSettings.aiProvider === 'claude' && (
                                <>
                                    <div className="setting-group">
                                        <label>Anthropic API Key</label>
                                        <input
                                            type="password"
                                            value={tempSettings.claudeApiKey || ''}
                                            onChange={e => setTempSettings({ ...tempSettings, claudeApiKey: e.target.value })}
                                            placeholder="sk-ant-..."
                                            className="api-key-input"
                                        />
                                        <p className="setting-hint"><a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">Get Key</a></p>
                                    </div>
                                    <div className="setting-group">
                                        <label>Claude Model</label>
                                        <div style={{ display: 'flex', gap: '8px' }}>
                                            {claudeModels.length > 0 ? (
                                                <select
                                                    value={tempSettings.claudeModel || 'claude-3-haiku-20240307'}
                                                    onChange={e => setTempSettings({ ...tempSettings, claudeModel: e.target.value })}
                                                    className="api-key-input"
                                                    style={{ flex: 1 }}
                                                >
                                                    {claudeModels.map(model => (
                                                        <option key={model} value={model}>{model}</option>
                                                    ))}
                                                </select>
                                            ) : (
                                                <input
                                                    type="text"
                                                    value={tempSettings.claudeModel || 'claude-3-haiku-20240307'}
                                                    onChange={e => setTempSettings({ ...tempSettings, claudeModel: e.target.value })}
                                                    placeholder="e.g. claude-3-haiku-20240307"
                                                    className="api-key-input"
                                                    style={{ flex: 1 }}
                                                />
                                            )}
                                            <button
                                                className="icon-btn"
                                                onClick={() => fetchModels('claude')}
                                                disabled={isLoadingModels || !tempSettings.claudeApiKey}
                                                title="Fetch available models"
                                                style={{ height: '38px', width: '38px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                            >
                                                <RefreshCw size={16} className={isLoadingModels ? 'spin' : ''} />
                                            </button>
                                        </div>
                                    </div>
                                </>
                            )}

                            {tempSettings.aiProvider === 'ollama' && (
                                <>
                                    <div className="setting-group">
                                        <label>Ollama Server URL</label>
                                        <input
                                            type="text"
                                            value={tempSettings.ollamaUrl || 'http://localhost:11434'}
                                            onChange={e => setTempSettings({ ...tempSettings, ollamaUrl: e.target.value })}
                                            placeholder="http://localhost:11434"
                                            className="api-key-input"
                                        />
                                        <p className="setting-hint">Default is http://localhost:11434</p>
                                    </div>
                                    <div className="setting-group">
                                        <label>Ollama Model</label>
                                        <div style={{ display: 'flex', gap: '8px' }}>
                                            {ollamaModels.length > 0 ? (
                                                <select
                                                    value={tempSettings.ollamaModel || 'llama3'}
                                                    onChange={e => setTempSettings({ ...tempSettings, ollamaModel: e.target.value })}
                                                    className="api-key-input"
                                                    style={{ flex: 1 }}
                                                >
                                                    {ollamaModels.map(model => (
                                                        <option key={model} value={model}>{model}</option>
                                                    ))}
                                                </select>
                                            ) : (
                                                <input
                                                    type="text"
                                                    value={tempSettings.ollamaModel || 'llama3'}
                                                    onChange={e => setTempSettings({ ...tempSettings, ollamaModel: e.target.value })}
                                                    placeholder="e.g. llama3"
                                                    className="api-key-input"
                                                    style={{ flex: 1 }}
                                                />
                                            )}
                                            <button
                                                className="icon-btn"
                                                onClick={() => fetchModels('ollama')}
                                                disabled={isLoadingModels}
                                                title="Fetch available models"
                                                style={{ height: '38px', width: '38px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                            >
                                                <RefreshCw size={16} className={isLoadingModels ? 'spin' : ''} />
                                            </button>
                                        </div>
                                        <p className="setting-hint">Make sure you have pulled this model (e.g. `ollama pull llama3`)</p>
                                    </div>
                                </>
                            )}



                            <div className="setting-divider"></div>
                            <h3 style={{ fontSize: '14px', marginBottom: '12px', color: 'var(--text-primary)' }}>AI Summary Preferences</h3>

                            <div className="setting-group">
                                <label>Tone</label>
                                <select
                                    value={tempSettings.summaryTone || 'neutral'}
                                    onChange={e => setTempSettings({ ...tempSettings, summaryTone: e.target.value as any })}
                                >
                                    <option value="neutral">Neutral</option>
                                    <option value="formal">Formal</option>
                                    <option value="witty">Witty</option>
                                    <option value="critical">Critical</option>
                                    <option value="eli5">Explain Like I'm 5</option>
                                </select>
                            </div>

                            <div className="setting-group">
                                <label>Language</label>
                                <select
                                    value={getLanguageConfig(tempSettings.summaryLanguage || tempSettings.readAloudLanguage).name}
                                    onChange={e => handleHarmonizedLanguageChange(e.target.value)}
                                >
                                    {SUPPORTED_LANGUAGES.map(lang => (
                                        <option key={lang.code} value={lang.name}>{lang.name}</option>
                                    ))}
                                </select>
                                <p className="setting-hint">Synchronized across AI Summary, AI Podcast, and Voice &amp; Speech</p>
                            </div>

                            <div className="setting-group">
                                <label>Length</label>
                                <select
                                    value={tempSettings.summaryLength || 'medium'}
                                    onChange={e => setTempSettings({ ...tempSettings, summaryLength: e.target.value as any })}
                                >
                                    <option value="short">Short</option>
                                    <option value="medium">Medium</option>
                                    <option value="long">Long</option>
                                </select>
                            </div>

                            <div className="setting-group">
                                <label>Depth</label>
                                <select
                                    value={tempSettings.summaryDepth || 'detailed'}
                                    onChange={e => setTempSettings({ ...tempSettings, summaryDepth: e.target.value as any })}
                                >
                                    <option value="brief">Brief</option>
                                    <option value="detailed">Detailed</option>
                                    <option value="comprehensive">Comprehensive</option>
                                </select>
                            </div>

                            <div className="setting-group">
                                <label>Custom Instructions</label>
                                <textarea
                                    value={tempSettings.summaryPrompt || ''}
                                    onChange={e => setTempSettings({ ...tempSettings, summaryPrompt: e.target.value })}
                                    placeholder="Any specific instructions..."
                                    className="api-key-input"
                                    style={{ minHeight: '60px', resize: 'vertical', fontFamily: 'inherit' }}
                                />
                            </div>

                            <div className="setting-divider"></div>
                            <h3 style={{ fontSize: '14px', marginBottom: '12px', color: 'var(--text-primary)' }}>PDF Newsreel Preferences</h3>

                            <div className="setting-group">
                                <label>Summary Length</label>
                                <select
                                    value={tempSettings.pdfSummaryLength || 'medium'}
                                    onChange={e => setTempSettings({ ...tempSettings, pdfSummaryLength: e.target.value as any })}
                                >
                                    <option value="short">Short</option>
                                    <option value="medium">Medium</option>
                                    <option value="long">Long</option>
                                </select>
                            </div>

                            <div className="setting-group">
                                <label>Summary Depth</label>
                                <select
                                    value={tempSettings.pdfSummaryDepth || 'detailed'}
                                    onChange={e => setTempSettings({ ...tempSettings, pdfSummaryDepth: e.target.value as any })}
                                >
                                    <option value="brief">Brief</option>
                                    <option value="detailed">Detailed</option>
                                    <option value="comprehensive">Comprehensive</option>
                                </select>
                            </div>

                            <div className="setting-divider"></div>
                            <h3 style={{ fontSize: '14px', marginBottom: '12px', color: 'var(--text-primary)' }}>Ask My Library Preferences</h3>

                            <div className="setting-group">
                                <label>Report Length</label>
                                <select
                                    value={tempSettings.askLibraryReportLength || 'medium'}
                                    onChange={e => setTempSettings({ ...tempSettings, askLibraryReportLength: e.target.value as any })}
                                >
                                    <option value="short">Short (Concise highlights)</option>
                                    <option value="medium">Medium (Balanced report)</option>
                                    <option value="long">Long (Extended report)</option>
                                </select>
                            </div>

                            <div className="setting-group">
                                <label>Report Depth</label>
                                <select
                                    value={tempSettings.askLibraryReportDepth || 'detailed'}
                                    onChange={e => setTempSettings({ ...tempSettings, askLibraryReportDepth: e.target.value as any })}
                                >
                                    <option value="brief">Brief (High-level takeaways)</option>
                                    <option value="detailed">Detailed (Key facts, figures &amp; context)</option>
                                    <option value="comprehensive">Comprehensive (Exhaustive cross-source analysis)</option>
                                </select>
                                <p className="setting-hint">Controls the length and analytical depth of Ask My Library reports and deep dives</p>
                            </div>

                            <div className="setting-divider"></div>
                            <h3 style={{ fontSize: '14px', marginBottom: '12px', color: 'var(--text-primary)' }}>AI Podcast Preferences</h3>

                            <div className="setting-group">
                                <label>Default Style</label>
                                <select
                                    value={tempSettings.podcastStyle || 'summary'}
                                    onChange={e => setTempSettings({ ...tempSettings, podcastStyle: e.target.value as any })}
                                >
                                    <option value="summary">Solo Summary (Single Narrator)</option>
                                    <option value="discussion">Two-Host Discussion (Alex &amp; Jordan)</option>
                                    <option value="news-brief">News Brief (Anchor Style)</option>
                                </select>
                            </div>

                            <div className="setting-group">
                                <label>Length</label>
                                <select
                                    value={tempSettings.podcastLength || 'medium'}
                                    onChange={e => setTempSettings({ ...tempSettings, podcastLength: e.target.value as any })}
                                >
                                    <option value="short">Short (~1-2 min)</option>
                                    <option value="medium">Medium (~3-4 min)</option>
                                    <option value="long">Long (~5-7 min)</option>
                                </select>
                            </div>

                            <div className="setting-group">
                                <label>Tone</label>
                                <select
                                    value={tempSettings.podcastTone || tempSettings.summaryTone || 'neutral'}
                                    onChange={e => setTempSettings({ ...tempSettings, podcastTone: e.target.value as any })}
                                >
                                    <option value="neutral">Neutral</option>
                                    <option value="formal">Formal</option>
                                    <option value="witty">Witty</option>
                                    <option value="critical">Critical</option>
                                    <option value="eli5">Explain Like I'm 5</option>
                                </select>
                            </div>

                            <div className="setting-group">
                                <label>Language</label>
                                <select
                                    value={getLanguageConfig(tempSettings.podcastLanguage || tempSettings.summaryLanguage || tempSettings.readAloudLanguage).name}
                                    onChange={e => handleHarmonizedLanguageChange(e.target.value)}
                                >
                                    {SUPPORTED_LANGUAGES.map(lang => (
                                        <option key={lang.code} value={lang.name}>{lang.name}</option>
                                    ))}
                                </select>
                                <p className="setting-hint">Synchronized with Voice &amp; Speech and AI Summary language so the voice always matches the script</p>
                            </div>

                            <div className="setting-group">
                                <label>Custom Instructions</label>
                                <textarea
                                    value={tempSettings.podcastCustomPrompt || ''}
                                    onChange={e => setTempSettings({ ...tempSettings, podcastCustomPrompt: e.target.value })}
                                    placeholder="Any specific instructions for podcast scripts..."
                                    className="api-key-input"
                                    style={{ minHeight: '60px', resize: 'vertical', fontFamily: 'inherit' }}
                                />
                            </div>

                            <div className="setting-divider"></div>
                            <h3 style={{ fontSize: '14px', marginBottom: '12px', color: 'var(--text-primary)' }}>Voice & Speech</h3>

                            <div className="setting-group">
                                <label>Voice Engine</label>
                                <select
                                    value={tempSettings.ttsProvider || 'free'}
                                    onChange={e => setTempSettings({ ...tempSettings, ttsProvider: e.target.value as any })}
                                >
                                    <option value="edge">Edge Neural (Free, High Quality)</option>
                                    <option value="free">Free Cloud (Google Translate)</option>
                                    <option value="system">System (Offline)</option>
                                    <option value="openai">OpenAI (Premium)</option>
                                </select>
                                <p className="setting-hint">
                                    {tempSettings.ttsProvider === 'edge' && "Uses Microsoft Edge neural voices (natural, free, desktop; falls back to native/cloud on mobile or error)."}
                                    {tempSettings.ttsProvider === 'free' && "Uses free Google Translate cloud voices."}
                                    {tempSettings.ttsProvider === 'system' && "Uses built-in OS/browser voices (offline)."}
                                    {tempSettings.ttsProvider === 'openai' && "Requires OpenAI API Key above."}
                                </p>
                            </div>

                            {tempSettings.ttsProvider === 'edge' && (() => {
                                const harmonizedLang = getLanguageConfig(
                                    tempSettings.readAloudLanguage || tempSettings.podcastLanguage || tempSettings.summaryLanguage
                                );
                                const genderFilter = tempSettings.edgeVoiceGender || 'auto';
                                const matchesGender = (v: EdgeVoiceInfo) => {
                                    if (genderFilter === 'female') return v.gender === 'Female';
                                    if (genderFilter === 'male') return v.gender === 'Male';
                                    return true;
                                };
                                const filteredVoices = edgeVoices.filter(matchesGender);
                                const multilingualVoices = filteredVoices.filter(v => v.isMultilingual);
                                const localVoices = filteredVoices.filter(
                                    v => !v.isMultilingual && v.langCode === harmonizedLang.code
                                );
                                const otherVoices = filteredVoices.filter(
                                    v => !v.isMultilingual && v.langCode !== harmonizedLang.code
                                );
                                const resolvedVoice = resolveEdgeVoice(
                                    harmonizedLang.code,
                                    tempSettings.edgeVoice,
                                    genderFilter
                                );
                                const isSelectedMultilingual = resolvedVoice.includes('Multilingual');
                                const formatVoiceLabel = (v: EdgeVoiceInfo, includeLocale: boolean) => {
                                    const style = v.personalities.length > 0 ? ` — ${v.personalities.join(', ')}` : '';
                                    const loc = includeLocale ? ` (${v.locale})` : '';
                                    return `${v.displayName}${loc} [${v.gender}]${style}`;
                                };

                                return (
                                    <div
                                        style={{
                                            marginLeft: '12px',
                                            paddingLeft: '12px',
                                            borderLeft: '2px solid var(--border-color)',
                                            marginBottom: '12px'
                                        }}
                                    >
                                        <div className="setting-group">
                                            <label>Voice Gender</label>
                                            <select
                                                value={genderFilter}
                                                onChange={e => {
                                                    const nextGender = e.target.value as 'auto' | 'female' | 'male';
                                                    setTempSettings(prev => {
                                                        const selectedInfo = edgeVoices.find(v => v.shortName === prev.edgeVoice);
                                                        const keepVoice =
                                                            !prev.edgeVoice ||
                                                            prev.edgeVoice === 'auto' ||
                                                            nextGender === 'auto' ||
                                                            (selectedInfo && selectedInfo.gender.toLowerCase() === nextGender);
                                                        return {
                                                            ...prev,
                                                            edgeVoiceGender: nextGender,
                                                            edgeVoice: keepVoice ? prev.edgeVoice : 'auto'
                                                        };
                                                    });
                                                }}
                                            >
                                                <option value="auto">Auto (Default)</option>
                                                <option value="female">Female</option>
                                                <option value="male">Male</option>
                                            </select>
                                        </div>

                                        <div className="setting-group">
                                            <label>Voice &amp; Style {isLoadingEdgeVoices ? '(Loading...)' : ''}</label>
                                            <select
                                                value={tempSettings.edgeVoice || 'auto'}
                                                onChange={e => setTempSettings({ ...tempSettings, edgeVoice: e.target.value })}
                                            >
                                                <option value="auto">Auto (Match Article Language &amp; Gender)</option>
                                                {multilingualVoices.length > 0 && (
                                                    <optgroup label="Multilingual Neural (Reads Any Language)">
                                                        {multilingualVoices.map(v => (
                                                            <option key={v.shortName} value={v.shortName}>
                                                                {formatVoiceLabel(v, true)}
                                                            </option>
                                                        ))}
                                                    </optgroup>
                                                )}
                                                {localVoices.length > 0 && (
                                                    <optgroup label={`${harmonizedLang.name} Neural Voices`}>
                                                        {localVoices.map(v => (
                                                            <option key={v.shortName} value={v.shortName}>
                                                                {formatVoiceLabel(v, true)}
                                                            </option>
                                                        ))}
                                                    </optgroup>
                                                )}
                                                {otherVoices.length > 0 && (
                                                    <optgroup label="Other Languages">
                                                        {otherVoices.map(v => (
                                                            <option key={v.shortName} value={v.shortName}>
                                                                {formatVoiceLabel(v, true)}
                                                            </option>
                                                        ))}
                                                    </optgroup>
                                                )}
                                            </select>
                                            <p className="setting-hint">Style &amp; tone (Warm, Expressive, Conversational, Authority, etc.) are built into each neural voice.</p>
                                        </div>

                                        <div className="setting-group">
                                            <label>Speaking Speed</label>
                                            <select
                                                value={String(tempSettings.edgeRate ?? 1.0)}
                                                onChange={e => setTempSettings({ ...tempSettings, edgeRate: Number(e.target.value) })}
                                            >
                                                <option value="0.8">0.8x (Slower)</option>
                                                <option value="0.9">0.9x</option>
                                                <option value="1">1.0x (Normal)</option>
                                                <option value="1.1">1.1x</option>
                                                <option value="1.25">1.25x (Faster)</option>
                                                <option value="1.5">1.5x (Fast)</option>
                                            </select>
                                        </div>

                                        <div className="setting-group">
                                            <label>Voice Pitch</label>
                                            <select
                                                value={isSelectedMultilingual ? '+0Hz' : (tempSettings.edgePitch || '+0Hz')}
                                                disabled={isSelectedMultilingual}
                                                onChange={e => setTempSettings({ ...tempSettings, edgePitch: e.target.value as any })}
                                            >
                                                <option value="-10Hz">Deeper (-10Hz)</option>
                                                <option value="-5Hz">Slightly Deeper (-5Hz)</option>
                                                <option value="+0Hz">Normal (0Hz)</option>
                                                <option value="+5Hz">Slightly Higher (+5Hz)</option>
                                                <option value="+10Hz">Higher (+10Hz)</option>
                                            </select>
                                            {isSelectedMultilingual && (
                                                <p className="setting-hint">Pitch adjustment is only supported for standard (non-Multilingual) voices.</p>
                                            )}
                                        </div>

                                        <div className="setting-group">
                                            <button
                                                type="button"
                                                className="btn-secondary"
                                                onClick={handlePreviewEdgeVoice}
                                                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                                            >
                                                {isPreviewingVoice ? <Square size={14} /> : <Volume2 size={14} />}
                                                <span>{isPreviewingVoice ? 'Stop Preview' : 'Preview Voice'}</span>
                                            </button>
                                        </div>
                                    </div>
                                );
                            })()}

                            <div className="setting-group">
                                <label>Language</label>
                                <select
                                    value={getLanguageConfig(tempSettings.readAloudLanguage || tempSettings.podcastLanguage || tempSettings.summaryLanguage).code}
                                    onChange={e => handleHarmonizedLanguageChange(e.target.value)}
                                >
                                    {SUPPORTED_LANGUAGES.map(lang => (
                                        <option key={lang.code} value={lang.code}>{lang.name}</option>
                                    ))}
                                </select>
                                <p className="setting-hint">Synchronized with AI Podcast &amp; Summary language so TTS voices always match the spoken script</p>
                            </div>

                            <div className="setting-divider"></div>
                            <h3 style={{ fontSize: '14px', marginBottom: '12px', color: 'var(--text-primary)' }}>Daily Newsreel</h3>

                            <div className="setting-group">
                                <label>Time Horizon</label>
                                <select
                                    value={tempSettings.dailyNewsreelTimeHorizon || 24}
                                    onChange={e => setTempSettings({ ...tempSettings, dailyNewsreelTimeHorizon: Number(e.target.value) as any })}
                                >
                                    {TIME_HORIZONS.map(horizon => (
                                        <option key={horizon.value} value={horizon.value}>{horizon.label}</option>
                                    ))}
                                </select>
                                <p className="setting-hint">Articles from this time period will be included in the Daily Newsreel</p>
                            </div>

                            <div className="setting-divider"></div>
                            <h3 style={{ fontSize: '14px', marginBottom: '12px', color: 'var(--text-primary)' }}>Newsreel AI Model</h3>

                            <div className="setting-group">
                                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                                    <input
                                        type="radio"
                                        name="newsreelAiMode"
                                        checked={tempSettings.newsreelUseGlobalAI !== false}
                                        onChange={() => setTempSettings({ ...tempSettings, newsreelUseGlobalAI: true })}
                                    />
                                    Use Global AI Settings
                                </label>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', marginTop: '8px' }}>
                                    <input
                                        type="radio"
                                        name="newsreelAiMode"
                                        checked={tempSettings.newsreelUseGlobalAI === false}
                                        onChange={() => setTempSettings({ ...tempSettings, newsreelUseGlobalAI: false })}
                                    />
                                    Use Separate Model for Newsreel
                                </label>
                                <p className="setting-hint">Choose a different AI model optimized for newsreel generation</p>
                            </div>

                            {tempSettings.newsreelUseGlobalAI === false && (
                                <>
                                    <div className="setting-group">
                                        <label>Newsreel AI Provider</label>
                                        <select
                                            value={tempSettings.newsreelAiProvider || 'gemini'}
                                            onChange={e => setTempSettings({ ...tempSettings, newsreelAiProvider: e.target.value as any })}
                                        >
                                            <option value="gemini">Google Gemini</option>
                                            <option value="openai">OpenAI</option>
                                            <option value="claude">Anthropic Claude</option>
                                            <option value="ollama">Ollama (Local)</option>
                                        </select>
                                    </div>

                                    {(!tempSettings.newsreelAiProvider || tempSettings.newsreelAiProvider === 'gemini') && (
                                        <>
                                            <div className="setting-group">
                                                <label>Gemini API Key</label>
                                                <input
                                                    type="password"
                                                    value={tempSettings.newsreelGeminiApiKey || tempSettings.geminiApiKey || ''}
                                                    onChange={e => setTempSettings({ ...tempSettings, newsreelGeminiApiKey: e.target.value })}
                                                    placeholder="Use global key or enter new"
                                                    className="api-key-input"
                                                />
                                            </div>
                                            <div className="setting-group">
                                                <label>Gemini Model</label>
                                                <div style={{ display: 'flex', gap: '8px' }}>
                                                    {newsreelGeminiModels.length > 0 ? (
                                                        <select
                                                            value={tempSettings.newsreelGeminiModel || 'gemini-2.5-flash'}
                                                            onChange={e => setTempSettings({ ...tempSettings, newsreelGeminiModel: e.target.value })}
                                                            className="api-key-input"
                                                            style={{ flex: 1 }}
                                                        >
                                                            {newsreelGeminiModels.map(model => (
                                                                <option key={model} value={model}>{model}</option>
                                                            ))}
                                                        </select>
                                                    ) : (
                                                        <input
                                                            type="text"
                                                            value={tempSettings.newsreelGeminiModel || 'gemini-2.5-flash'}
                                                            onChange={e => setTempSettings({ ...tempSettings, newsreelGeminiModel: e.target.value })}
                                                            placeholder="e.g. gemini-2.5-flash"
                                                            className="api-key-input"
                                                            style={{ flex: 1 }}
                                                        />
                                                    )}
                                                    <button
                                                        className="icon-btn"
                                                        onClick={() => fetchNewsreelModels('gemini')}
                                                        disabled={isLoadingNewsreelModels || !(tempSettings.newsreelGeminiApiKey || tempSettings.geminiApiKey)}
                                                        title="Fetch available models"
                                                        style={{ height: '38px', width: '38px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                                    >
                                                        <RefreshCw size={16} className={isLoadingNewsreelModels ? 'spin' : ''} />
                                                    </button>
                                                </div>
                                            </div>
                                        </>
                                    )}

                                    {tempSettings.newsreelAiProvider === 'openai' && (
                                        <>
                                            <div className="setting-group">
                                                <label>OpenAI API Key</label>
                                                <input
                                                    type="password"
                                                    value={tempSettings.newsreelOpenaiApiKey || tempSettings.openaiApiKey || ''}
                                                    onChange={e => setTempSettings({ ...tempSettings, newsreelOpenaiApiKey: e.target.value })}
                                                    placeholder="Use global key or enter new"
                                                    className="api-key-input"
                                                />
                                            </div>
                                            <div className="setting-group">
                                                <label>OpenAI Model</label>
                                                <div style={{ display: 'flex', gap: '8px' }}>
                                                    {newsreelOpenaiModels.length > 0 ? (
                                                        <select
                                                            value={tempSettings.newsreelOpenaiModel || 'gpt-4o-mini'}
                                                            onChange={e => setTempSettings({ ...tempSettings, newsreelOpenaiModel: e.target.value })}
                                                            className="api-key-input"
                                                            style={{ flex: 1 }}
                                                        >
                                                            {newsreelOpenaiModels.map(model => (
                                                                <option key={model} value={model}>{model}</option>
                                                            ))}
                                                        </select>
                                                    ) : (
                                                        <input
                                                            type="text"
                                                            value={tempSettings.newsreelOpenaiModel || 'gpt-4o-mini'}
                                                            onChange={e => setTempSettings({ ...tempSettings, newsreelOpenaiModel: e.target.value })}
                                                            placeholder="e.g. gpt-4o-mini"
                                                            className="api-key-input"
                                                            style={{ flex: 1 }}
                                                        />
                                                    )}
                                                    <button
                                                        className="icon-btn"
                                                        onClick={() => fetchNewsreelModels('openai')}
                                                        disabled={isLoadingNewsreelModels || !(tempSettings.newsreelOpenaiApiKey || tempSettings.openaiApiKey)}
                                                        title="Fetch available models"
                                                        style={{ height: '38px', width: '38px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                                    >
                                                        <RefreshCw size={16} className={isLoadingNewsreelModels ? 'spin' : ''} />
                                                    </button>
                                                </div>
                                            </div>
                                        </>
                                    )}

                                    {tempSettings.newsreelAiProvider === 'claude' && (
                                        <>
                                            <div className="setting-group">
                                                <label>Claude API Key</label>
                                                <input
                                                    type="password"
                                                    value={tempSettings.newsreelClaudeApiKey || tempSettings.claudeApiKey || ''}
                                                    onChange={e => setTempSettings({ ...tempSettings, newsreelClaudeApiKey: e.target.value })}
                                                    placeholder="Use global key or enter new"
                                                    className="api-key-input"
                                                />
                                            </div>
                                            <div className="setting-group">
                                                <label>Claude Model</label>
                                                <div style={{ display: 'flex', gap: '8px' }}>
                                                    {newsreelClaudeModels.length > 0 ? (
                                                        <select
                                                            value={tempSettings.newsreelClaudeModel || 'claude-3-haiku-20240307'}
                                                            onChange={e => setTempSettings({ ...tempSettings, newsreelClaudeModel: e.target.value })}
                                                            className="api-key-input"
                                                            style={{ flex: 1 }}
                                                        >
                                                            {newsreelClaudeModels.map(model => (
                                                                <option key={model} value={model}>{model}</option>
                                                            ))}
                                                        </select>
                                                    ) : (
                                                        <input
                                                            type="text"
                                                            value={tempSettings.newsreelClaudeModel || 'claude-3-haiku-20240307'}
                                                            onChange={e => setTempSettings({ ...tempSettings, newsreelClaudeModel: e.target.value })}
                                                            placeholder="e.g. claude-3-haiku-20240307"
                                                            className="api-key-input"
                                                            style={{ flex: 1 }}
                                                        />
                                                    )}
                                                    <button
                                                        className="icon-btn"
                                                        onClick={() => fetchNewsreelModels('claude')}
                                                        disabled={isLoadingNewsreelModels}
                                                        title="Fetch available models"
                                                        style={{ height: '38px', width: '38px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                                    >
                                                        <RefreshCw size={16} className={isLoadingNewsreelModels ? 'spin' : ''} />
                                                    </button>
                                                </div>
                                            </div>
                                        </>
                                    )}

                                    {tempSettings.newsreelAiProvider === 'ollama' && (
                                        <>
                                            <div className="setting-group">
                                                <label>Ollama Server URL</label>
                                                <input
                                                    type="text"
                                                    value={tempSettings.newsreelOllamaUrl || tempSettings.ollamaUrl || 'http://localhost:11434'}
                                                    onChange={e => setTempSettings({ ...tempSettings, newsreelOllamaUrl: e.target.value })}
                                                    placeholder="http://localhost:11434"
                                                    className="api-key-input"
                                                />
                                            </div>
                                            <div className="setting-group">
                                                <label>Ollama Model</label>
                                                <div style={{ display: 'flex', gap: '8px' }}>
                                                    {newsreelOllamaModels.length > 0 ? (
                                                        <select
                                                            value={tempSettings.newsreelOllamaModel || 'llama3'}
                                                            onChange={e => setTempSettings({ ...tempSettings, newsreelOllamaModel: e.target.value })}
                                                            className="api-key-input"
                                                            style={{ flex: 1 }}
                                                        >
                                                            {newsreelOllamaModels.map(model => (
                                                                <option key={model} value={model}>{model}</option>
                                                            ))}
                                                        </select>
                                                    ) : (
                                                        <input
                                                            type="text"
                                                            value={tempSettings.newsreelOllamaModel || 'llama3'}
                                                            onChange={e => setTempSettings({ ...tempSettings, newsreelOllamaModel: e.target.value })}
                                                            placeholder="e.g. llama3.1:8b"
                                                            className="api-key-input"
                                                            style={{ flex: 1 }}
                                                        />
                                                    )}
                                                    <button
                                                        className="icon-btn"
                                                        onClick={() => fetchNewsreelModels('ollama')}
                                                        disabled={isLoadingNewsreelModels}
                                                        title="Fetch available models"
                                                        style={{ height: '38px', width: '38px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                                    >
                                                        <RefreshCw size={16} className={isLoadingNewsreelModels ? 'spin' : ''} />
                                                    </button>
                                                </div>
                                                <p className="setting-hint">Recommended: llama3.1:8b, mistral:7b for best results</p>
                                            </div>
                                        </>
                                    )}
                                </>
                            )}
                        </>
                    )}



                    {activeTab === 'email' && (
                        <>
                            <div className="setting-group">
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={tempSettings.emailEnabled}
                                        onChange={(e) => setTempSettings({
                                            ...tempSettings,
                                            emailEnabled: e.target.checked
                                        })}
                                        style={{ marginRight: '8px' }}
                                    />
                                    Enable Daily Email
                                </label>
                            </div>

                            <div className="setting-group">
                                <label>Send Time (24-hour format)</label>
                                <input
                                    type="time"
                                    value={tempSettings.emailSendTime}
                                    onChange={(e) => setTempSettings({
                                        ...tempSettings,
                                        emailSendTime: e.target.value
                                    })}
                                    className="api-key-input"
                                />
                            </div>

                            <div className="setting-group">
                                <label>Time Horizon (hours to look back)</label>
                                <select
                                    value={tempSettings.emailTimeHorizon}
                                    onChange={(e) => setTempSettings({
                                        ...tempSettings,
                                        emailTimeHorizon: parseInt(e.target.value)
                                    })}
                                >
                                    <option value="6">6 hours</option>
                                    <option value="12">12 hours</option>
                                    <option value="24">24 hours</option>
                                </select>
                            </div>

                            <div className="setting-divider"></div>
                            <h3 style={{ fontSize: '14px', marginBottom: '12px', color: 'var(--text-primary)' }}>SMTP Settings</h3>

                            <div className="setting-group">
                                <label>SMTP Host</label>
                                <input
                                    type="text"
                                    value={tempSettings.emailSmtpHost}
                                    onChange={(e) => setTempSettings({
                                        ...tempSettings,
                                        emailSmtpHost: e.target.value
                                    })}
                                    placeholder="smtp.gmail.com"
                                    className="api-key-input"
                                />
                            </div>

                            <div className="setting-group">
                                <label>SMTP Port</label>
                                <input
                                    type="number"
                                    value={tempSettings.emailSmtpPort}
                                    onChange={(e) => setTempSettings({
                                        ...tempSettings,
                                        emailSmtpPort: parseInt(e.target.value)
                                    })}
                                    placeholder="587"
                                    className="api-key-input"
                                />
                            </div>

                            <div className="setting-group">
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={tempSettings.emailSmtpSecure}
                                        onChange={(e) => setTempSettings({
                                            ...tempSettings,
                                            emailSmtpSecure: e.target.checked,
                                            // Auto-switch port: 465 for SSL, 587 for STARTTLS
                                            emailSmtpPort: e.target.checked ? 465 : 587
                                        })}
                                        style={{ marginRight: '8px' }}
                                    />
                                    Use SSL/TLS (Direct SSL)
                                </label>
                                <div style={{ fontSize: '11px', color: '#888', marginTop: '4px', marginLeft: '24px' }}>
                                    {tempSettings.emailSmtpSecure
                                        ? '✓ Port 465 (Direct SSL)'
                                        : '✓ Port 587 (STARTTLS)'}
                                </div>
                            </div>

                            <div className="setting-group">
                                <label>SMTP Username</label>
                                <input
                                    type="text"
                                    value={tempSettings.emailSmtpUser}
                                    onChange={(e) => setTempSettings({
                                        ...tempSettings,
                                        emailSmtpUser: e.target.value
                                    })}
                                    className="api-key-input"
                                />
                            </div>

                            <div className="setting-group">
                                <label>SMTP Password</label>
                                <input
                                    type="password"
                                    value={tempSettings.emailSmtpPassword}
                                    onChange={(e) => setTempSettings({
                                        ...tempSettings,
                                        emailSmtpPassword: e.target.value
                                    })}
                                    className="api-key-input"
                                />
                            </div>

                            <div className="setting-group">
                                <label>From Email</label>
                                <input
                                    type="email"
                                    value={tempSettings.emailFrom}
                                    onChange={(e) => setTempSettings({
                                        ...tempSettings,
                                        emailFrom: e.target.value
                                    })}
                                    className="api-key-input"
                                />
                            </div>

                            <div className="setting-group">
                                <label>To Email</label>
                                <input
                                    type="email"
                                    value={tempSettings.emailTo}
                                    onChange={(e) => setTempSettings({
                                        ...tempSettings,
                                        emailTo: e.target.value
                                    })}
                                    className="api-key-input"
                                />
                            </div>

                            <div className="setting-divider"></div>
                            <div className="setting-group" style={{ display: 'flex', gap: '10px' }}>
                                <button className="btn-secondary" onClick={handleTestEmail}>Test Connection</button>
                                <button className="btn-secondary" onClick={handleSendTestNewsreel}>Send Test Newsreel</button>
                            </div>
                        </>
                    )}




                    {activeTab === 'about' && (
                        <div className="setting-group about">
                            <div style={{ textAlign: 'center', marginTop: '12px', color: 'var(--text-secondary)' }}>
                                © Simone Bianco {new Date().getFullYear()}<br />
                                Version {packageJson.version}
                            </div>
                            {onShowTutorial && (
                                <div style={{ textAlign: 'center', marginTop: '24px' }}>
                                    <button
                                        className="btn-primary"
                                        onClick={() => {
                                            setShowSettings(false);
                                            onShowTutorial();
                                        }}
                                        style={{ padding: '10px 20px' }}
                                    >
                                        Show Tutorial
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    {activeTab === 'help' && (
                        <Suspense fallback={<div style={{ padding: '16px', color: 'var(--text-secondary)' }}>Loading...</div>}>
                            <HelpSection />
                        </Suspense>
                    )}
                </div>
                {
                    activeTab !== 'about' && (
                        <div className="modal-footer">
                            <button className="btn-primary" onClick={() => {
                                if (isPreviewingVoice) {
                                    TTSService.stopCurrent();
                                    setIsPreviewingVoice(false);
                                }
                                onSettingsChange(tempSettings);
                                setShowSettings(false);
                            }}>
                                Save Changes
                            </button>
                        </div>
                    )
                }
            </div >
        </div >
    );

    return (
        <>
            <div className={`toolbar ${hideButtons ? 'toolbar-minimal' : ''}`}>
                <div className="toolbar-left">
                </div>
                {!hideButtons && (
                    <div className="toolbar-right">
                        {onOpenAskLibrary && (
                            <button
                                className="icon-btn ask-ai-btn"
                                onClick={onOpenAskLibrary}
                                data-tooltip="Ask My Library (Cmd+Shift+K)"
                            >
                                <Sparkles size={18} />
                            </button>
                        )}
                        {onOpenDriveMode && (
                            <button
                                className="icon-btn drive-mode-btn"
                                onClick={onOpenDriveMode}
                                data-tooltip="Drive Time Audio Player"
                            >
                                <Gauge size={18} />
                            </button>
                        )}
                        {onOpenDailyNewsreel && (
                            <button
                                className="newsreel-btn"
                                onClick={onOpenDailyNewsreel}
                                data-tooltip={`Daily Newsreel (${TIME_HORIZONS.find(h => h.value === settings.dailyNewsreelTimeHorizon)?.label || '24 Hours'})`}
                            >
                                <Newspaper size={18} />
                                <span>Daily Newsreel</span>
                            </button>
                        )}
                        {selectedCount > 0 && onOpenNewsreel && (
                            <button
                                className="newsreel-btn"
                                onClick={onOpenNewsreel}
                                data-tooltip={`Create Newsreel from ${selectedCount} articles`}
                            >
                                <Newspaper size={18} />
                                <span>Newsreel ({selectedCount})</span>
                            </button>
                        )}
                        <button
                            className="icon-btn"
                            onClick={() => setShowReadingStats(true)}
                            data-tooltip="Reading Stats"
                        >
                            <BarChart3 size={18} />
                        </button>
                        <button
                            className="icon-btn"
                            onClick={() => setShowFeedHealth(true)}
                            data-tooltip="Feed Health"
                        >
                            <Activity size={18} />
                        </button>
                        <button
                            className={`refresh-btn ${isRefreshing ? 'spinning' : ''}`}
                            onClick={onRefresh}
                            disabled={isRefreshing}
                            data-tooltip="Refresh Feeds"
                        >
                            <RefreshCw size={18} />
                        </button>
                        <button
                            className="settings-btn"
                            onClick={openSettings}
                            data-tooltip="Settings"
                        >
                            <Settings size={18} />
                        </button>
                    </div>
                )}
            </div>
            {createPortal(modal, document.body)}
            {showReadingStats && createPortal(
                <Suspense fallback={null}>
                    <ReadingStatsView
                        onClose={() => setShowReadingStats(false)}
                        feedTitles={Object.fromEntries(feeds.map(f => [f.id, f.title]))}
                    />
                </Suspense>,
                document.body
            )}
            {showFeedHealth && createPortal(
                <Suspense fallback={null}>
                    <FeedHealth
                        feeds={feeds}
                        onClose={() => setShowFeedHealth(false)}
                    />
                </Suspense>,
                document.body
            )}
        </>
    );
}
