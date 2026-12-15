import { useState, useEffect, useRef } from 'react';
import { X, Mic, Play, Pause, Loader, FileText, Radio } from 'lucide-react';
import { AppSettings, PodcastStyle, SummaryLength } from '../types';
import { AIPodcastService, GeneratedPodcast } from '../services/aiPodcastService';
import { TTSService } from '../services/ttsService';
import { safeFetch } from '../utils/fetchUtils';
import { getLanguageConfig, SUPPORTED_LANGUAGES } from '../utils/languageUtils';
import './AIPodcast.css';

interface AIPodcastProps {
    articleTitle: string;
    articleContent: string;
    settings: AppSettings;
    onClose: () => void;
}

const STYLE_OPTIONS: { id: PodcastStyle; name: string; icon: any; description: string }[] = [
    { id: 'summary', name: 'Summary', icon: FileText, description: 'Conversational summary' },
    { id: 'discussion', name: 'Discussion', icon: Radio, description: 'Two-host dialogue' },
    { id: 'news-brief', name: 'News Brief', icon: Mic, description: 'Professional news style' }
];

export default function AIPodcast({ articleTitle, articleContent, settings, onClose }: AIPodcastProps) {
    const defaultLang = getLanguageConfig(
        settings.podcastLanguage || settings.summaryLanguage || settings.readAloudLanguage
    ).name;
    const [style, setStyle] = useState<PodcastStyle>(settings.podcastStyle || 'summary');
    const [length, setLength] = useState<SummaryLength>(settings.podcastLength || 'medium');
    const [language, setLanguage] = useState<string>(defaultLang);
    const [isGenerating, setIsGenerating] = useState(false);
    const [progress, setProgress] = useState(0);
    const [status, setStatus] = useState('');
    const [podcast, setPodcast] = useState<GeneratedPodcast | null>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const isPlayingRef = useRef(false);
    const currentAudioRef = useRef<HTMLAudioElement | null>(null);
    const hasAIConfigured = Boolean(
        settings.geminiApiKey ||
        settings.openaiApiKey ||
        settings.claudeApiKey ||
        settings.aiProvider === 'ollama'
    );

    // Stop audio when component unmounts or closes
    useEffect(() => {
        return () => {
            console.log('AIPodcast unmounting, stopping audio');
            isPlayingRef.current = false;
            if (currentAudioRef.current) {
                currentAudioRef.current.pause();
                currentAudioRef.current = null;
            }
            TTSService.stopCurrent();
        };
    }, []);

    const handleGenerate = async () => {
        setIsGenerating(true);
        setError(null);
        setProgress(0);
        setPodcast(null);

        try {
            const result = await AIPodcastService.generatePodcast({
                articleTitle,
                articleContent,
                settings,
                style,
                length,
                tone: settings.podcastTone || settings.summaryTone || 'neutral',
                language,
                customPrompt: settings.podcastCustomPrompt,
                onProgress: (p, s) => {
                    setProgress(p);
                    setStatus(s);
                }
            });
            setPodcast(result);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Failed to generate podcast');
        } finally {
            setIsGenerating(false);
        }
    };

    const cleanScriptForSpeech = (script: string): string => {
        return script
            // Remove markdown headers (# ## ###)
            .replace(/^#{1,6}\s+/gm, '')
            // Remove markdown bold/italic (**text** or *text*)
            .replace(/\*\*([^*]+)\*\*/g, '$1')
            .replace(/\*([^*]+)\*/g, '$1')
            // Remove markdown links [text](url) -> text
            .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
            // Remove stage directions in brackets or parenthetical stage cues
            .replace(/\[.*?\]/g, '')
            .replace(/\((?:[^)]*\b(?:sound|music|intro|outro|pause|sfx|applause|laugh|sigh)\b[^)]*)\)/gi, '')
            // Remove standalone stage-direction lines (without dialogue colons)
            .replace(/^\s*(?:intro|outro|theme music|music fades|sound effect)\s*$/gmi, '')
            // Remove extra whitespace and newlines
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    };

    const parseDialogue = (script: string): Array<{ speaker: string; text: string }> => {
        const lines = script.split('\n');
        const dialogue: Array<{ speaker: string; text: string }> = [];
        let currentSpeaker: 'alex' | 'jordan' | 'narrator' = 'narrator';
        const speakableRegex = /[a-zA-Z0-9\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF]/;

        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;

            // Match speaker headers like "Alex: text", "- Alex:", or "Alex (Host):"
            const match = trimmed.match(/^(?:[-•*]\s*)?(Alex|Jordan)(?:\s*\([^)]*\))?\s*:\s*(.*)$/i);
            if (match) {
                currentSpeaker = match[1].toLowerCase() as 'alex' | 'jordan';
                const spokenText = match[2].trim();
                if (spokenText && speakableRegex.test(spokenText)) {
                    dialogue.push({
                        speaker: currentSpeaker,
                        text: spokenText
                    });
                }
            } else if (speakableRegex.test(trimmed)) {
                dialogue.push({
                    speaker: currentSpeaker,
                    text: trimmed
                });
            }
        }

        return dialogue;
    };

    const playDialogueWithOpenAI = async (dialogue: Array<{ speaker: string; text: string }>) => {
        const voiceMap: Record<string, string> = {
            'alex': 'echo',      // Male voice
            'jordan': 'shimmer', // Female voice
            'narrator': 'alloy'  // Neutral voice
        };

        for (let i = 0; i < dialogue.length; i++) {
            if (!isPlayingRef.current) break;
            const { speaker, text } = dialogue[i];
            const voice = voiceMap[speaker] || 'alloy';

            const response = await safeFetch('https://api.openai.com/v1/audio/speech', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${settings.openaiApiKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    model: 'tts-1',
                    voice,
                    input: text
                })
            });

            if (!isPlayingRef.current) break;
            if (!response.ok) throw new Error('OpenAI TTS failed');

            const audioBlob = await response.blob();
            const audioUrl = URL.createObjectURL(audioBlob);

            await new Promise<void>((resolve, reject) => {
                if (!isPlayingRef.current) return resolve();
                const audio = new Audio(audioUrl);
                currentAudioRef.current = audio;
                audio.onended = () => {
                    currentAudioRef.current = null;
                    resolve();
                };
                audio.onerror = () => {
                    currentAudioRef.current = null;
                    if (!isPlayingRef.current) return resolve();
                    reject(new Error('Audio playback failed'));
                };
                audio.play().catch(() => resolve());
            });
        }
    };

    const playDialogueWithTTS = async (
        dialogue: Array<{ speaker: string; text: string }>,
        targetLanguage?: string,
        provider: 'system' | 'openai' | 'free' | 'edge' = 'free'
    ) => {
        const langConfig = getLanguageConfig(
            targetLanguage || settings.podcastLanguage || settings.summaryLanguage || settings.readAloudLanguage
        );
        const ttsLang = langConfig.code;

        let useEdgeTTS = provider === 'edge' && TTSService.isEdgeTTSAvailable();

        for (let i = 0; i < dialogue.length; i++) {
            if (!isPlayingRef.current) break;
            const { speaker, text } = dialogue[i];

            const rateMap: Record<string, number> = {
                'alex': 0.93,
                'jordan': 1.08,
                'narrator': 1.0
            };
            const rate = rateMap[speaker] || 1.0;

            if (useEdgeTTS) {
                // Use Edge-TTS with language-matched neural voices for each speaker
                const voiceMap: Record<string, string> = {
                    'alex': langConfig.edgeVoices.alex,
                    'jordan': langConfig.edgeVoices.jordan,
                    'narrator': langConfig.edgeVoices.narrator
                };

                const voice = voiceMap[speaker] || langConfig.edgeVoices.narrator;

                try {
                    await new Promise<void>((resolve, reject) => {
                        if (!isPlayingRef.current) return resolve();
                        TTSService.speakEdgeTTS(
                            text,
                            voice,
                            1.0, // Normal rate; base SSML rate/pitch applied from settings
                            () => resolve(),
                            (error) => {
                                if (!isPlayingRef.current) return resolve();
                                reject(error);
                            },
                            {
                                ssmlRate: settings.edgeRate ?? 1.0,
                                pitch: settings.edgePitch ?? '+0Hz'
                            }
                        ).catch((err) => {
                            if (!isPlayingRef.current) return resolve();
                            reject(err);
                        });
                    });
                    continue;
                } catch (error) {
                    console.warn('Edge-TTS unavailable or failed, falling back to TTSService.speak:', error);
                    useEdgeTTS = false;
                }
            }

            await new Promise<void>((resolve, reject) => {
                if (!isPlayingRef.current) return resolve();
                TTSService.speak({
                    text,
                    language: ttsLang,
                    playbackRate: rate,
                    ttsProvider: provider === 'system' ? 'system' : 'free',
                    useSystemVoice: provider === 'system',
                    onEnd: () => resolve(),
                    onError: (error) => {
                        if (!isPlayingRef.current) return resolve();
                        console.error('TTS error:', error);
                        reject(error);
                    }
                }).catch((err) => {
                    if (!isPlayingRef.current) return resolve();
                    reject(err);
                });
            });
        }
    };

    const handlePlay = async () => {
        if (!podcast?.script) return;

        if (isPlaying) {
            console.log('Stopping playback');
            isPlayingRef.current = false;
            if (currentAudioRef.current) {
                currentAudioRef.current.pause();
                currentAudioRef.current = null;
            }
            await TTSService.stopCurrent();
            setIsPlaying(false);
        } else {
            console.log('Starting playback');
            isPlayingRef.current = true;
            setIsPlaying(true);
            const provider = settings.ttsProvider || 'free';

            // Clean the script before speaking
            const cleanedScript = cleanScriptForSpeech(podcast.script);
            console.log('Cleaned script:', cleanedScript.substring(0, 100));

            try {
                // Always match voice language to the podcast script language
                const activeLang = getLanguageConfig(
                    podcast.language || language || settings.podcastLanguage || settings.summaryLanguage || settings.readAloudLanguage
                );
                const activeStyle = podcast.style || style;
                // Check if this is a discussion style with dialogue
                const isDiscussion = activeStyle === 'discussion' && /(^|\n)\s*(?:[-•*]\s*)?(?:Alex|Jordan)(?:\s*\([^)]*\))?\s*:/i.test(cleanedScript);
                const dialogue = isDiscussion ? parseDialogue(cleanedScript) : [];
                console.log('Is discussion:', isDiscussion, 'Style:', activeStyle, 'Language:', activeLang.name, 'Lines:', dialogue.length);

                if (isDiscussion && dialogue.length > 0) {
                    // Play parsed dialogue with different voices
                    if (provider === 'openai' && settings.openaiApiKey) {
                        console.log('Using OpenAI multi-voice');
                        await playDialogueWithOpenAI(dialogue);
                    } else {
                        console.log('Using TTS multi-voice for', activeLang.name);
                        await playDialogueWithTTS(dialogue, activeLang.name, provider);
                    }
                    console.log('Dialogue playback complete');
                } else {
                    // Single voice playback for summary and news-brief styles
                    console.log('Using single voice, provider:', provider, 'language:', activeLang.code);
                    if (provider === 'openai' && settings.openaiApiKey) {
                        const response = await safeFetch('https://api.openai.com/v1/audio/speech', {
                            method: 'POST',
                            headers: {
                                'Authorization': `Bearer ${settings.openaiApiKey}`,
                                'Content-Type': 'application/json'
                            },
                            body: JSON.stringify({
                                model: 'tts-1',
                                voice: 'alloy',
                                input: cleanedScript
                            })
                        });

                        if (!response.ok) throw new Error('OpenAI TTS failed');

                        const audioBlob = await response.blob();
                        const audioUrl = URL.createObjectURL(audioBlob);
                        const audio = new Audio(audioUrl);
                        currentAudioRef.current = audio;

                        await new Promise<void>((resolve) => {
                            audio.onended = () => {
                                currentAudioRef.current = null;
                                console.log('Audio ended');
                                resolve();
                            };
                            audio.onerror = () => {
                                currentAudioRef.current = null;
                                console.error('Audio error');
                                resolve();
                            };
                            audio.play().catch(() => {
                                currentAudioRef.current = null;
                                resolve();
                            });
                        });
                    } else {
                        await new Promise<void>((resolve) => {
                            TTSService.speak({
                                text: cleanedScript,
                                language: activeLang.code,
                                playbackRate: 1.0,
                                ttsProvider: provider,
                                voice: settings.edgeVoice,
                                edgeVoiceGender: settings.edgeVoiceGender,
                                edgePitch: settings.edgePitch,
                                edgeRate: settings.edgeRate,
                                useSystemVoice: provider === 'system',
                                onEnd: () => {
                                    console.log('TTS ended');
                                    resolve();
                                },
                                onError: (error) => {
                                    console.error('TTS error:', error);
                                    resolve();
                                }
                            });
                        });
                    }
                }

                console.log('Playback finished, setting isPlaying to false');
                isPlayingRef.current = false;
                setIsPlaying(false);
            } catch (e) {
                console.error('TTS error:', e);
                isPlayingRef.current = false;
                setIsPlaying(false);
            }
        }
    };

    const formatDuration = (seconds: number): string => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    };

    return (
        <div className="ai-podcast-overlay" onClick={onClose}>
            <div className="ai-podcast-container" onClick={e => e.stopPropagation()}>
                <div className="ai-podcast-header">
                    <h2><Mic size={22} /> AI Podcast</h2>
                    <button className="close-btn" onClick={onClose}>
                        <X size={20} />
                    </button>
                </div>

                <div className="ai-podcast-content">
                    {!podcast ? (
                        <>
                            <div className="podcast-intro">
                                <p>Transform this article into an AI-generated podcast. Choose a style and let AI create a script that will be read aloud.</p>
                            </div>

                            <div className="style-selector">
                                <label>Podcast Style</label>
                                <div className="style-options">
                                    {STYLE_OPTIONS.map(opt => {
                                        const Icon = opt.icon;
                                        return (
                                            <button
                                                key={opt.id}
                                                className={`style-option ${style === opt.id ? 'active' : ''}`}
                                                onClick={() => setStyle(opt.id)}
                                            >
                                                <Icon size={24} />
                                                <span className="style-name">{opt.name}</span>
                                                <span className="style-desc">{opt.description}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            <div className="podcast-options-row">
                                <div className="podcast-option-field">
                                    <label>Length</label>
                                    <select
                                        value={length}
                                        onChange={e => setLength(e.target.value as SummaryLength)}
                                    >
                                        <option value="short">Short (~1-2 min)</option>
                                        <option value="medium">Medium (~3-4 min)</option>
                                        <option value="long">Long (~5-7 min)</option>
                                    </select>
                                </div>
                                <div className="podcast-option-field">
                                    <label>Language &amp; Voice</label>
                                    <select
                                        value={language}
                                        onChange={e => setLanguage(e.target.value)}
                                    >
                                        {SUPPORTED_LANGUAGES.map(lang => (
                                            <option key={lang.code} value={lang.name}>
                                                {lang.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            {isGenerating ? (
                                <div className="generating-state">
                                    <Loader size={32} className="spin" />
                                    <p>{status}</p>
                                    <div className="progress-bar">
                                        <div className="progress-fill" style={{ width: `${progress}%` }} />
                                    </div>
                                </div>
                            ) : (
                                <button
                                    className="generate-btn"
                                    onClick={handleGenerate}
                                    disabled={!hasAIConfigured}
                                >
                                    <Mic size={20} />
                                    Generate Podcast
                                </button>
                            )}

                            {error && (
                                <div className="error-message">{error}</div>
                            )}

                            {!hasAIConfigured && (
                                <div className="api-warning">
                                    ⚠️ Configure an AI API key in Settings to use this feature
                                </div>
                            )}
                        </>
                    ) : (
                        <div className="podcast-result">
                            <div className="podcast-player-ui">
                                <button
                                    className="play-button"
                                    onClick={handlePlay}
                                >
                                    {isPlaying ? <Pause size={32} /> : <Play size={32} />}
                                </button>
                                <div className="podcast-info">
                                    <div className="podcast-title">{articleTitle}</div>
                                    <div className="podcast-meta">
                                        {STYLE_OPTIONS.find(s => s.id === (podcast.style || style))?.name} •{' '}
                                        {podcast.language || language} •{' '}
                                        Est. {formatDuration(podcast.duration || 0)}
                                    </div>
                                </div>
                            </div>

                            <div className="script-preview">
                                <h4>Script</h4>
                                <div className="script-text">
                                    {podcast.script}
                                </div>
                            </div>

                            <button
                                className="regenerate-btn"
                                onClick={() => {
                                    isPlayingRef.current = false;
                                    if (currentAudioRef.current) {
                                        currentAudioRef.current.pause();
                                        currentAudioRef.current = null;
                                    }
                                    TTSService.stopCurrent();
                                    setIsPlaying(false);
                                    setPodcast(null);
                                }}
                            >
                                Try Different Style / Settings
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
