/**
 * Cross-platform Text-to-Speech Service
 * 
 * This service provides TTS functionality that works across:
 * - Electron (desktop): Uses google-tts-api via IPC
 * - Android/iOS (Capacitor): Uses native TTS plugin
 * - Web: Falls back to browser speechSynthesis
 */

import { Capacitor } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { getLanguageConfig, resolveEdgeVoice } from '../utils/languageUtils';
import type { EdgeVoiceInfo } from '../types';

export interface TTSOptions {
    text: string;
    language?: string;
    playbackRate?: number;
    voice?: string; // For Edge-TTS: voice name like "en-US-AriaNeural" or "auto"
    ttsProvider?: 'system' | 'openai' | 'free' | 'edge';
    edgeVoiceGender?: 'auto' | 'female' | 'male';
    edgePitch?: string;
    edgeRate?: number;
    useSystemVoice?: boolean; // Force browser/system speechSynthesis instead of cloud TTS
    onEnd?: () => void;
    onError?: (error: Error) => void;
}

export interface TTSController {
    pause: () => void;
    resume: () => void;
    stop: () => void;
    setRate: (rate: number) => void;
}

class TTSServiceClass {
    private currentAudio: HTMLAudioElement | null = null;
    private isPlaying: boolean = false;
    private isPaused: boolean = false;
    private currentRate: number = 1.0;
    private currentSessionId: number = 0;
    private cachedEdgeVoices: EdgeVoiceInfo[] | null = null;

    /**
     * Check if we're running on Electron
     */
    private isElectron(): boolean {
        return !!(window as any).ipcRenderer;
    }

    /**
     * Check if Edge-TTS should be attempted (available on Electron desktop)
     */
    isEdgeTTSAvailable(): boolean {
        return this.isElectron();
    }

    /**
     * Check if we're running on a native mobile platform (Android/iOS)
     */
    private isNative(): boolean {
        return Capacitor.isNativePlatform();
    }

    /**
     * Speak text using the most appropriate TTS engine for the current platform
     */
    async speak(options: TTSOptions): Promise<TTSController> {
        const {
            text,
            language = 'en',
            playbackRate = 1.0,
            voice,
            ttsProvider,
            edgeVoiceGender,
            edgePitch,
            edgeRate,
            useSystemVoice = false,
            onEnd,
            onError
        } = options;
        const langConfig = getLanguageConfig(language);
        this.currentRate = playbackRate;

        // Stop any current playback
        await this.stopCurrent();

        try {
            if (this.isNative()) {
                // Use Capacitor TTS on Android/iOS (expects BCP-47 locale)
                return await this.speakNative(text, langConfig.locale, playbackRate, onEnd, onError);
            } else if (useSystemVoice || ttsProvider === 'system') {
                // Explicit System (Offline) voice selection on desktop/web
                return this.speakBrowser(text, langConfig.locale, playbackRate, onEnd, onError);
            } else if (ttsProvider === 'edge' && this.isElectron()) {
                // Use Edge Neural TTS via pure-Node msedge-tts IPC with google-tts-api fallback
                const resolvedVoice = resolveEdgeVoice(language, voice, edgeVoiceGender);
                return await this.speakEdgeElectron(
                    text,
                    resolvedVoice,
                    langConfig.code,
                    playbackRate,
                    edgeRate ?? 1.0,
                    edgePitch ?? '+0Hz',
                    onEnd,
                    onError
                );
            } else if (this.isElectron()) {
                // Use IPC to google-tts-api on Electron (expects 2-letter code)
                return await this.speakElectron(text, langConfig.code, playbackRate, onEnd, onError);
            } else {
                // Fallback to browser speechSynthesis
                return this.speakBrowser(text, langConfig.locale, playbackRate, onEnd, onError);
            }
        } catch (error) {
            console.error('TTS error:', error);
            onError?.(error instanceof Error ? error : new Error(String(error)));
            // Fallback to browser TTS on error
            return this.speakBrowser(text, langConfig.locale, playbackRate, onEnd, onError);
        }
    }

    /**
     * Native TTS using Capacitor plugin (Android/iOS)
     */
    private async speakNative(
        text: string,
        language: string,
        _rate: number,
        onEnd?: () => void,
        onError?: (error: Error) => void
    ): Promise<TTSController> {
        const sessionId = ++this.currentSessionId;
        this.isPlaying = true;
        this.isPaused = false;
        // Limit for Android TTS is often around 4000 chars. Use 3000 to be safe.
        const chunks = this.splitTextIntoChunks(text, 3000);
        let currentChunkIndex = 0;
        let isStopped = false;

        const runChunkLoop = async (startIndex: number) => {
            try {
                for (let i = startIndex; i < chunks.length; i++) {
                    if (sessionId !== this.currentSessionId || !this.isPlaying || this.isPaused || isStopped) {
                        return;
                    }
                    currentChunkIndex = i;

                    await TextToSpeech.speak({
                        text: chunks[i],
                        lang: language,
                        rate: this.currentRate,
                        pitch: 1.0,
                        volume: 1.0,
                        category: 'playback',
                    });
                }

                if (sessionId === this.currentSessionId && this.isPlaying && !this.isPaused && !isStopped) {
                    this.isPlaying = false;
                    onEnd?.();
                }
            } catch (error) {
                if (sessionId === this.currentSessionId && !isStopped) {
                    this.isPlaying = false;
                    console.error('Native TTS error:', error);
                    onError?.(error instanceof Error ? error : new Error(String(error)));
                }
            }
        };

        // Start playing from beginning
        runChunkLoop(0);

        return {
            pause: async () => {
                this.isPaused = true;
                try {
                    await TextToSpeech.stop();
                } catch (e) {
                    console.warn('Failed to stop native TTS on pause:', e);
                }
            },
            resume: () => {
                if (this.isPaused && this.isPlaying && !isStopped) {
                    this.isPaused = false;
                    runChunkLoop(currentChunkIndex);
                }
            },
            stop: async () => {
                isStopped = true;
                this.isPlaying = false;
                this.isPaused = false;
                try {
                    await TextToSpeech.stop();
                } catch (e) {
                    console.warn('Failed to stop native TTS:', e);
                }
            },
            setRate: (newRate: number) => {
                this.currentRate = newRate;
            }
        };
    }

    /**
     * Shared Electron streaming queue for base64 MP3 segments fetched chunk-by-chunk over IPC.
     */
    private runElectronAudioQueue(
        chunks: string[],
        rate: number,
        fetchChunkAudio: (chunk: string) => Promise<string[]>,
        onEnd?: () => void,
        onError?: (error: Error) => void
    ): TTSController {
        const sessionId = ++this.currentSessionId;
        this.isPlaying = true;
        this.isPaused = false;
        this.currentRate = rate;

        const audioSegments: string[] = [];
        let currentIndex = 0;
        let isFetchingComplete = false;

        const playNext = () => {
            if (sessionId !== this.currentSessionId || !this.isPlaying) {
                return;
            }

            if (this.isPaused) {
                return;
            }

            if (currentIndex >= audioSegments.length) {
                if (isFetchingComplete) {
                    this.isPlaying = false;
                    this.currentAudio = null;
                    onEnd?.();
                }
                return;
            }

            const segment = audioSegments[currentIndex];
            currentIndex++;

            const audio = new Audio(`data:audio/mp3;base64,${segment}`);
            audio.playbackRate = this.currentRate;
            this.currentAudio = audio;

            audio.onended = () => {
                if (sessionId !== this.currentSessionId || !this.isPlaying) return;
                this.currentAudio = null;
                playNext();
            };

            audio.onerror = (e) => {
                console.warn('Audio segment error, skipping to next segment:', e);
                if (sessionId !== this.currentSessionId || !this.isPlaying) return;
                this.currentAudio = null;
                playNext();
            };

            if (!this.isPaused) {
                audio.play().catch((e) => {
                    console.error('Audio play error:', e);
                    if (sessionId !== this.currentSessionId || !this.isPlaying) return;
                    this.currentAudio = null;
                    playNext();
                });
            }
        };

        const controller: TTSController = {
            pause: () => {
                this.isPaused = true;
                if (this.currentAudio) {
                    this.currentAudio.pause();
                }
            },
            resume: () => {
                this.isPaused = false;
                if (this.currentAudio) {
                    this.currentAudio.play().catch(e => console.warn('Audio resume error:', e));
                } else if (this.isPlaying) {
                    playNext();
                }
            },
            stop: () => {
                if (sessionId === this.currentSessionId) {
                    this.currentSessionId++;
                    this.isPlaying = false;
                    this.isPaused = false;
                    if (this.currentAudio) {
                        this.currentAudio.pause();
                        this.currentAudio = null;
                    }
                }
            },
            setRate: (newRate: number) => {
                this.currentRate = newRate;
                if (this.currentAudio) {
                    this.currentAudio.playbackRate = newRate;
                }
            }
        };

        // Fetch segments in background and start playback as soon as the first arrives
        (async () => {
            try {
                for (let i = 0; i < chunks.length; i++) {
                    if (sessionId !== this.currentSessionId || !this.isPlaying) {
                        return;
                    }

                    const base64List = await fetchChunkAudio(chunks[i]);

                    if (sessionId !== this.currentSessionId || !this.isPlaying) {
                        return;
                    }

                    audioSegments.push(...base64List);

                    if (!this.currentAudio && !this.isPaused) {
                        playNext();
                    }
                }

                isFetchingComplete = true;

                if (!this.currentAudio && !this.isPaused) {
                    if (currentIndex < audioSegments.length) {
                        playNext();
                    } else {
                        this.isPlaying = false;
                        onEnd?.();
                    }
                }
            } catch (error) {
                console.error('TTS fetch error:', error);
                if (sessionId === this.currentSessionId) {
                    this.isPlaying = false;
                    onError?.(error instanceof Error ? error : new Error(String(error)));
                }
            }
        })();

        // Controller returned immediately so pause/resume/speed buttons work right away
        return controller;
    }

    /**
     * Electron TTS using google-tts-api via IPC with streaming queue,
     * instant pause/resume, and real-time playback speed control.
     */
    private async speakElectron(
        text: string,
        language: string,
        rate: number,
        onEnd?: () => void,
        onError?: (error: Error) => void
    ): Promise<TTSController> {
        const ipcRenderer = (window as any).ipcRenderer;
        if (!ipcRenderer) {
            throw new Error('IPC not available');
        }

        const chunks = this.splitTextIntoChunks(text, 200);
        return this.runElectronAudioQueue(
            chunks,
            rate,
            (chunk) => ipcRenderer.invoke('fetch-tts', { text: chunk, lang: language }),
            onEnd,
            onError
        );
    }

    /**
     * Electron Edge Neural TTS via IPC with automatic per-session fallback to google-tts-api.
     */
    private async speakEdgeElectron(
        text: string,
        voice: string,
        fallbackLangCode: string,
        playbackRate: number,
        ssmlRate: number,
        ssmlPitch: string,
        onEnd?: () => void,
        onError?: (error: Error) => void
    ): Promise<TTSController> {
        const ipcRenderer = (window as any).ipcRenderer;
        if (!ipcRenderer) {
            throw new Error('IPC not available');
        }

        const chunks = this.splitTextIntoChunks(text, 1200);
        let useGoogleFallback = false;
        let edgeErrorMsg = '';

        const fetchGoogleSubChunks = async (chunk: string): Promise<string[]> => {
            const subChunks = this.splitTextIntoChunks(chunk, 200);
            const results: string[] = [];
            for (const subChunk of subChunks) {
                const base64List: string[] = await ipcRenderer.invoke('fetch-tts', {
                    text: subChunk,
                    lang: fallbackLangCode
                });
                results.push(...base64List);
            }
            return results;
        };

        return this.runElectronAudioQueue(
            chunks,
            playbackRate,
            async (chunk) => {
                if (!useGoogleFallback) {
                    try {
                        const base64Audio: string = await ipcRenderer.invoke('fetch-edge-tts', {
                            text: chunk,
                            voice,
                            rate: ssmlRate,
                            pitch: ssmlPitch
                        });
                        if (base64Audio && base64Audio.length > 0) {
                            return [base64Audio];
                        }
                        throw new Error('Edge-TTS returned empty audio');
                    } catch (err) {
                        edgeErrorMsg = err instanceof Error ? err.message : String(err);
                        console.warn('Edge-TTS failed, falling back to Free Cloud TTS for remaining chunks:', err);
                        useGoogleFallback = true;
                    }
                }
                try {
                    return await fetchGoogleSubChunks(chunk);
                } catch (fallbackErr) {
                    const fallbackMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
                    if (edgeErrorMsg) {
                        throw new Error(`Edge-TTS failed (${edgeErrorMsg}); fallback also failed: ${fallbackMsg}`);
                    }
                    throw fallbackErr;
                }
            },
            onEnd,
            onError
        );
    }

    /**
     * Edge-TTS using Microsoft Edge's neural voices via IPC (used for multi-voice dialogue turns)
     */
    async speakEdgeTTS(
        text: string,
        voice: string,
        rate: number,
        onEnd?: () => void,
        onError?: (error: Error) => void,
        edgeOptions?: { ssmlRate?: number; pitch?: string }
    ): Promise<TTSController> {
        const ipcRenderer = (window as any).ipcRenderer;
        if (!ipcRenderer) {
            throw new Error('IPC not available');
        }

        const sessionId = ++this.currentSessionId;
        this.isPlaying = true;
        this.isPaused = false;
        this.currentRate = rate;

        try {
            // Synthesize with configured base SSML rate/pitch; playbackRate scales live in HTMLAudioElement
            const base64Audio: string = await ipcRenderer.invoke('fetch-edge-tts', {
                text,
                voice,
                rate: edgeOptions?.ssmlRate ?? 1.0,
                pitch: edgeOptions?.pitch ?? '+0Hz'
            });

            if (sessionId !== this.currentSessionId || !this.isPlaying) {
                onEnd?.();
                return {
                    pause: () => {},
                    resume: () => {},
                    stop: () => {},
                    setRate: () => {}
                };
            }

            if (!base64Audio || base64Audio.length === 0) {
                throw new Error('Edge-TTS returned empty audio');
            }

            const audio = new Audio(`data:audio/mp3;base64,${base64Audio}`);
            audio.playbackRate = this.currentRate;
            this.currentAudio = audio;

            audio.onended = () => {
                if (sessionId !== this.currentSessionId) return;
                this.isPlaying = false;
                this.isPaused = false;
                if (this.currentAudio === audio) {
                    this.currentAudio = null;
                }
                onEnd?.();
            };

            audio.onerror = () => {
                if (sessionId !== this.currentSessionId) return;
                this.isPlaying = false;
                this.isPaused = false;
                if (this.currentAudio === audio) {
                    this.currentAudio = null;
                }
                onError?.(new Error('Audio playback failed'));
            };

            if (!this.isPaused) {
                await audio.play();
            }
        } catch (error) {
            if (sessionId !== this.currentSessionId) {
                onEnd?.();
                return {
                    pause: () => {},
                    resume: () => {},
                    stop: () => {},
                    setRate: () => {}
                };
            }
            this.isPlaying = false;
            this.isPaused = false;
            const err = error instanceof Error ? error : new Error(String(error));
            onError?.(err);
            throw err;
        }

        return {
            pause: () => {
                if (sessionId !== this.currentSessionId) return;
                this.isPaused = true;
                if (this.currentAudio) {
                    this.currentAudio.pause();
                }
            },
            resume: () => {
                if (sessionId !== this.currentSessionId) return;
                this.isPaused = false;
                if (this.currentAudio) {
                    this.currentAudio.play().catch(e => console.warn('Audio resume error:', e));
                }
            },
            stop: () => {
                if (sessionId === this.currentSessionId) {
                    this.currentSessionId++;
                    this.isPlaying = false;
                    this.isPaused = false;
                    if (this.currentAudio) {
                        this.currentAudio.pause();
                        this.currentAudio = null;
                    }
                    onEnd?.();
                }
            },
            setRate: (newRate: number) => {
                this.currentRate = newRate;
                if (this.currentAudio) {
                    this.currentAudio.playbackRate = newRate;
                }
            }
        };
    }

    /**
     * Browser TTS using Web Speech API (chunked sequentially for long texts)
     */
    private speakBrowser(
        text: string,
        language: string,
        rate: number,
        onEnd?: () => void,
        onError?: (error: Error) => void
    ): TTSController {
        const sessionId = ++this.currentSessionId;
        this.isPlaying = true;
        this.isPaused = false;
        this.currentRate = rate;

        const langConfig = getLanguageConfig(language);
        const chunks = this.splitTextIntoChunks(text, 240);
        let chunkIndex = 0;

        const pickVoice = (): SpeechSynthesisVoice | undefined => {
            const voices = window.speechSynthesis.getVoices();
            if (voices.length === 0) return undefined;
            const exactLocale = voices.find(v => v.lang.toLowerCase() === langConfig.locale.toLowerCase());
            const codeMatch = voices.find(v => v.lang.toLowerCase().startsWith(langConfig.code.toLowerCase()));
            return exactLocale || codeMatch;
        };

        const speakNextChunk = () => {
            if (sessionId !== this.currentSessionId || !this.isPlaying) {
                return;
            }

            if (chunkIndex >= chunks.length) {
                this.isPlaying = false;
                onEnd?.();
                return;
            }

            const utterance = new SpeechSynthesisUtterance(chunks[chunkIndex]);
            chunkIndex++;
            utterance.lang = langConfig.locale;
            utterance.rate = this.currentRate;

            const matchedVoice = pickVoice();
            if (matchedVoice) {
                utterance.voice = matchedVoice;
            }

            utterance.onend = () => {
                if (sessionId !== this.currentSessionId || !this.isPlaying) return;
                speakNextChunk();
            };

            utterance.onerror = (event) => {
                if (sessionId !== this.currentSessionId || !this.isPlaying) return;
                // Ignore 'interrupted'/'canceled' when stop() cancels utterances
                if (event.error === 'interrupted' || event.error === 'canceled') return;
                this.isPlaying = false;
                onError?.(new Error(event.error || 'Speech synthesis error'));
            };

            window.speechSynthesis.speak(utterance);
        };

        speakNextChunk();

        return {
            pause: () => {
                this.isPaused = true;
                window.speechSynthesis.pause();
            },
            resume: () => {
                this.isPaused = false;
                window.speechSynthesis.resume();
            },
            stop: () => {
                if (sessionId === this.currentSessionId) {
                    this.currentSessionId++;
                    this.isPlaying = false;
                    this.isPaused = false;
                    window.speechSynthesis.cancel();
                }
            },
            setRate: (newRate: number) => {
                this.currentRate = newRate;
                // Applies automatically to subsequent chunks
            }
        };
    }

    /**
     * Split text into chunks for APIs with character limits
     */
    private splitTextIntoChunks(text: string, maxLength: number): string[] {
        const chunks: string[] = [];

        if (text.length <= maxLength) {
            chunks.push(text);
            return chunks;
        }

        // Split by sentences first
        const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];
        let currentChunk = '';

        for (const sentence of sentences) {
            if ((currentChunk + sentence).length <= maxLength) {
                currentChunk += sentence;
            } else {
                if (currentChunk) chunks.push(currentChunk);
                // If single sentence is too long, split by words
                if (sentence.length > maxLength) {
                    const words = sentence.split(' ');
                    let wordChunk = '';
                    for (const word of words) {
                        if ((wordChunk + ' ' + word).length <= maxLength) {
                            wordChunk += (wordChunk ? ' ' : '') + word;
                        } else {
                            if (wordChunk) chunks.push(wordChunk);
                            wordChunk = word;
                        }
                    }
                    if (wordChunk) currentChunk = wordChunk;
                } else {
                    currentChunk = sentence;
                }
            }
        }

        if (currentChunk) chunks.push(currentChunk);
        return chunks;
    }

    /**
     * Stop current TTS playback
     */
    async stopCurrent(): Promise<void> {
        this.currentSessionId++;
        this.isPlaying = false;
        this.isPaused = false;

        // Stop HTML5 Audio
        if (this.currentAudio) {
            this.currentAudio.pause();
            this.currentAudio = null;
        }

        // Stop browser speech synthesis
        if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
            try {
                window.speechSynthesis.cancel();
            } catch (e) {
                // Ignore
            }
        }

        // Stop native TTS
        if (this.isNative()) {
            try {
                await TextToSpeech.stop();
            } catch (e) {
                // Ignore errors when stopping
            }
        }
    }

    /**
     * Check if TTS is currently playing
     */
    isCurrentlyPlaying(): boolean {
        return this.isPlaying;
    }

    /**
     * Fetch cached list of Microsoft Edge Neural voices (with gender & personality tags)
     */
    async getEdgeVoices(): Promise<EdgeVoiceInfo[]> {
        if (this.cachedEdgeVoices && this.cachedEdgeVoices.length > 0) {
            return this.cachedEdgeVoices;
        }
        const ipcRenderer = (window as any).ipcRenderer;
        if (ipcRenderer) {
            try {
                const voices: EdgeVoiceInfo[] = await ipcRenderer.invoke('list-edge-tts-voices');
                if (Array.isArray(voices) && voices.length > 0) {
                    this.cachedEdgeVoices = voices;
                    return voices;
                }
            } catch (e) {
                console.warn('Failed to fetch Edge Neural voice list:', e);
            }
        }
        return [
            {
                shortName: 'en-US-AndrewMultilingualNeural',
                displayName: 'Andrew (Multilingual)',
                gender: 'Male',
                locale: 'en-US',
                langCode: 'en',
                personalities: ['Warm', 'Confident', 'Authentic'],
                isMultilingual: true,
            },
            {
                shortName: 'en-US-AvaMultilingualNeural',
                displayName: 'Ava (Multilingual)',
                gender: 'Female',
                locale: 'en-US',
                langCode: 'en',
                personalities: ['Expressive', 'Caring', 'Friendly'],
                isMultilingual: true,
            },
            {
                shortName: 'it-IT-GiuseppeMultilingualNeural',
                displayName: 'Giuseppe (Multilingual)',
                gender: 'Male',
                locale: 'it-IT',
                langCode: 'it',
                personalities: ['Warm', 'Expressive'],
                isMultilingual: true,
            },
            {
                shortName: 'it-IT-IsabellaNeural',
                displayName: 'Isabella',
                gender: 'Female',
                locale: 'it-IT',
                langCode: 'it',
                personalities: ['Friendly', 'Positive'],
                isMultilingual: false,
            },
            {
                shortName: 'it-IT-DiegoNeural',
                displayName: 'Diego',
                gender: 'Male',
                locale: 'it-IT',
                langCode: 'it',
                personalities: ['Friendly', 'Positive'],
                isMultilingual: false,
            },
            {
                shortName: 'en-US-AriaNeural',
                displayName: 'Aria',
                gender: 'Female',
                locale: 'en-US',
                langCode: 'en',
                personalities: ['Positive', 'Confident'],
                isMultilingual: false,
            },
        ];
    }

    /**
     * Get available voices (for voice selection UI if needed)
     */
    async getAvailableVoices(): Promise<{ name: string; lang: string }[]> {
        if (this.isNative()) {
            try {
                const result = await TextToSpeech.getSupportedVoices();
                return result.voices.map(v => ({ name: v.name || 'Default', lang: v.lang || 'en' }));
            } catch {
                return [{ name: 'Default', lang: 'en' }];
            }
        } else {
            // Web Speech API voices
            if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
                return window.speechSynthesis.getVoices().map(v => ({
                    name: v.name,
                    lang: v.lang
                }));
            }
            return [{ name: 'Default', lang: 'en' }];
        }
    }
}

// Export singleton instance
export const TTSService = new TTSServiceClass();
