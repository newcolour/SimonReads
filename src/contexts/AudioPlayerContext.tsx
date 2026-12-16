import React, { createContext, useContext, useState, useRef, useCallback, useEffect, useMemo } from 'react';

export interface AudioTrack {
    id?: string;
    url: string;
    title: string;
    artwork?: string;
    articleId?: string;
    duration?: string;
    feedTitle?: string;
    type?: 'podcast' | 'tts';
}

interface AudioQueueState {
    currentTrack: AudioTrack | null;
    volume: number;
    isMuted: boolean;
    playbackRate: number;
    queue: AudioTrack[];
    queueIndex: number;
    isDriveModeOpen: boolean;
}

interface AudioTimeState {
    isPlaying: boolean;
    currentTime: number;
    duration: number;
}

export interface AudioQueueContextValue extends AudioQueueState {
    play: (track: AudioTrack) => void;
    pause: () => void;
    resume: () => void;
    stop: () => void;
    seek: (time: number) => void;
    setVolume: (volume: number) => void;
    toggleMute: () => void;
    skip: (seconds: number) => void;
    setPlaybackRate: (rate: number) => void;
    audioRef: React.RefObject<HTMLAudioElement>;
    // Queue & Drive Mode features
    addToQueue: (track: AudioTrack) => void;
    addTracksToQueue: (tracks: AudioTrack[]) => void;
    removeFromQueue: (index: number) => void;
    clearQueue: () => void;
    playNext: () => void;
    playPrevious: () => void;
    playQueueIndex: (index: number) => void;
    reorderQueue: (startIndex: number, endIndex: number) => void;
    openDriveMode: () => void;
    closeDriveMode: () => void;
}

export interface AudioPlayerContextValue extends AudioQueueContextValue, AudioTimeState {}

const AudioQueueContext = createContext<AudioQueueContextValue | null>(null);
const AudioTimeContext = createContext<AudioTimeState | null>(null);

/**
 * Subscribe only to queue, track, volume, and controls — never re-renders on `timeupdate`.
 */
export function useAudioQueue(): AudioQueueContextValue {
    const context = useContext(AudioQueueContext);
    if (!context) {
        throw new Error('useAudioQueue must be used within an AudioPlayerProvider');
    }
    return context;
}

/**
 * Subscribe only to fast-changing playback time/duration/isPlaying updates.
 */
export function useAudioTime(): AudioTimeState {
    const context = useContext(AudioTimeContext);
    if (!context) {
        throw new Error('useAudioTime must be used within an AudioPlayerProvider');
    }
    return context;
}

/**
 * Backward-compatible combined hook for player widgets that show elapsed/remaining time.
 */
export function useAudioPlayer(): AudioPlayerContextValue {
    return {
        ...useAudioQueue(),
        ...useAudioTime(),
    };
}

export function AudioPlayerProvider({ children }: { children: React.ReactNode }) {
    const audioRef = useRef<HTMLAudioElement>(null);
    const [queueState, setQueueState] = useState<AudioQueueState>({
        currentTrack: null,
        volume: 1,
        isMuted: false,
        playbackRate: 1,
        queue: [],
        queueIndex: -1,
        isDriveModeOpen: false,
    });
    const [timeState, setTimeState] = useState<AudioTimeState>({
        isPlaying: false,
        currentTime: 0,
        duration: 0,
    });

    const queueStateRef = useRef(queueState);
    queueStateRef.current = queueState;

    const playTrackInternal = useCallback((track: AudioTrack, index?: number) => {
        const audio = audioRef.current;
        if (!audio) return;

        const current = queueStateRef.current;

        if (current.currentTrack?.url === track.url && audio.src.includes(track.url)) {
            audio.play().catch(e => console.warn('Audio resume failed:', e));
            return;
        }

        audio.src = track.url;
        audio.volume = current.volume;
        audio.muted = current.isMuted;
        audio.playbackRate = current.playbackRate;
        audio.play().catch(e => console.warn('Audio play failed:', e));

        setQueueState(prev => ({
            ...prev,
            currentTrack: track,
            queueIndex: typeof index === 'number' ? index : prev.queue.findIndex(t => t.url === track.url),
        }));
        setTimeState({
            currentTime: 0,
            duration: 0,
            isPlaying: true,
        });
    }, []);

    const playNext = useCallback(() => {
        const { queue, queueIndex } = queueStateRef.current;
        if (queue.length === 0) return;

        const nextIndex = queueIndex + 1;
        if (nextIndex < queue.length) {
            playTrackInternal(queue[nextIndex], nextIndex);
        } else {
            setTimeState(prev => ({ ...prev, isPlaying: false }));
        }
    }, [playTrackInternal]);

    const playPrevious = useCallback(() => {
        const { queue, queueIndex } = queueStateRef.current;
        if (queue.length === 0) return;

        if (audioRef.current && audioRef.current.currentTime > 3) {
            audioRef.current.currentTime = 0;
            return;
        }

        const prevIndex = queueIndex - 1;
        if (prevIndex >= 0) {
            playTrackInternal(queue[prevIndex], prevIndex);
        }
    }, [playTrackInternal]);

    useEffect(() => {
        const audio = audioRef.current;
        if (!audio) return;

        const handleTimeUpdate = () => {
            setTimeState(prev => ({ ...prev, currentTime: audio.currentTime }));
        };

        const handleLoadedMetadata = () => {
            setTimeState(prev => ({ ...prev, duration: audio.duration }));
        };

        const handleEnded = () => {
            const { queue, queueIndex } = queueStateRef.current;
            if (queue.length > 0 && queueIndex < queue.length - 1) {
                playNext();
            } else {
                setTimeState(prev => ({ ...prev, isPlaying: false }));
            }
        };

        const handlePlay = () => {
            setTimeState(prev => ({ ...prev, isPlaying: true }));
        };

        const handlePause = () => {
            setTimeState(prev => ({ ...prev, isPlaying: false }));
        };

        audio.addEventListener('timeupdate', handleTimeUpdate);
        audio.addEventListener('loadedmetadata', handleLoadedMetadata);
        audio.addEventListener('ended', handleEnded);
        audio.addEventListener('play', handlePlay);
        audio.addEventListener('pause', handlePause);

        return () => {
            audio.removeEventListener('timeupdate', handleTimeUpdate);
            audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
            audio.removeEventListener('ended', handleEnded);
            audio.removeEventListener('play', handlePlay);
            audio.removeEventListener('pause', handlePause);
        };
    }, [playNext]);

    const play = useCallback((track: AudioTrack) => {
        const normalizedTrack = {
            ...track,
            id: track.id || track.articleId || `track_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`
        };

        setQueueState(prev => {
            const existsIndex = prev.queue.findIndex(t => t.url === normalizedTrack.url);
            const newQueue = [...prev.queue];
            let newIndex = existsIndex;

            if (existsIndex === -1) {
                newQueue.push(normalizedTrack);
                newIndex = newQueue.length - 1;
            }

            return {
                ...prev,
                queue: newQueue,
                queueIndex: newIndex
            };
        });

        playTrackInternal(normalizedTrack);
    }, [playTrackInternal]);

    const addToQueue = useCallback((track: AudioTrack) => {
        const normalizedTrack = {
            ...track,
            id: track.id || track.articleId || `track_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`
        };

        setQueueState(prev => {
            if (prev.queue.some(t => t.url === normalizedTrack.url)) {
                return prev;
            }
            return {
                ...prev,
                queue: [...prev.queue, normalizedTrack]
            };
        });
    }, []);

    const addTracksToQueue = useCallback((tracks: AudioTrack[]) => {
        setQueueState(prev => {
            const existingUrls = new Set(prev.queue.map(t => t.url));
            const newTracks = tracks
                .filter(t => !existingUrls.has(t.url))
                .map(t => ({
                    ...t,
                    id: t.id || t.articleId || `track_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`
                }));

            if (newTracks.length === 0) return prev;
            return {
                ...prev,
                queue: [...prev.queue, ...newTracks]
            };
        });
    }, []);

    const removeFromQueue = useCallback((index: number) => {
        setQueueState(prev => {
            const newQueue = prev.queue.filter((_, i) => i !== index);
            let newQueueIndex = prev.queueIndex;

            if (index < prev.queueIndex) {
                newQueueIndex -= 1;
            } else if (index === prev.queueIndex) {
                newQueueIndex = Math.min(newQueueIndex, newQueue.length - 1);
            }

            return {
                ...prev,
                queue: newQueue,
                queueIndex: newQueueIndex
            };
        });
    }, []);

    const clearQueue = useCallback(() => {
        setQueueState(prev => ({
            ...prev,
            queue: prev.currentTrack ? [prev.currentTrack] : [],
            queueIndex: prev.currentTrack ? 0 : -1
        }));
    }, []);

    const playQueueIndex = useCallback((index: number) => {
        const { queue } = queueStateRef.current;
        if (index >= 0 && index < queue.length) {
            playTrackInternal(queue[index], index);
        }
    }, [playTrackInternal]);

    const reorderQueue = useCallback((startIndex: number, endIndex: number) => {
        setQueueState(prev => {
            const result = Array.from(prev.queue);
            const [removed] = result.splice(startIndex, 1);
            result.splice(endIndex, 0, removed);

            let newQueueIndex = prev.queueIndex;
            if (prev.queueIndex === startIndex) {
                newQueueIndex = endIndex;
            } else if (startIndex < prev.queueIndex && endIndex >= prev.queueIndex) {
                newQueueIndex -= 1;
            } else if (startIndex > prev.queueIndex && endIndex <= prev.queueIndex) {
                newQueueIndex += 1;
            }

            return {
                ...prev,
                queue: result,
                queueIndex: newQueueIndex
            };
        });
    }, []);

    const openDriveMode = useCallback(() => {
        setQueueState(prev => ({ ...prev, isDriveModeOpen: true }));
    }, []);

    const closeDriveMode = useCallback(() => {
        setQueueState(prev => ({ ...prev, isDriveModeOpen: false }));
    }, []);

    const pause = useCallback(() => {
        audioRef.current?.pause();
        setTimeState(prev => ({ ...prev, isPlaying: false }));
    }, []);

    const resume = useCallback(() => {
        audioRef.current?.play().catch(e => console.warn('Resume error:', e));
        setTimeState(prev => ({ ...prev, isPlaying: true }));
    }, []);

    const stop = useCallback(() => {
        const audio = audioRef.current;
        if (audio) {
            audio.pause();
            audio.currentTime = 0;
            audio.src = '';
        }
        setQueueState(prev => ({
            ...prev,
            currentTrack: null,
            queueIndex: -1
        }));
        setTimeState({
            isPlaying: false,
            currentTime: 0,
            duration: 0,
        });
    }, []);

    const seek = useCallback((time: number) => {
        const audio = audioRef.current;
        if (audio) {
            audio.currentTime = Math.max(0, Math.min(audio.duration || 0, time));
        }
    }, []);

    const setVolume = useCallback((volume: number) => {
        const audio = audioRef.current;
        if (audio) {
            audio.volume = volume;
        }
        setQueueState(prev => ({ ...prev, volume, isMuted: volume === 0 }));
    }, []);

    const toggleMute = useCallback(() => {
        const audio = audioRef.current;
        if (audio) {
            audio.muted = !queueStateRef.current.isMuted;
        }
        setQueueState(prev => ({ ...prev, isMuted: !prev.isMuted }));
    }, []);

    const skip = useCallback((seconds: number) => {
        const audio = audioRef.current;
        if (audio) {
            audio.currentTime = Math.max(0, Math.min(audio.duration || 0, audio.currentTime + seconds));
        }
    }, []);

    const setPlaybackRate = useCallback((rate: number) => {
        const audio = audioRef.current;
        if (audio) {
            audio.playbackRate = rate;
        }
        setQueueState(prev => ({ ...prev, playbackRate: rate }));
    }, []);

    const queueContextValue = useMemo<AudioQueueContextValue>(
        () => ({
            ...queueState,
            play,
            pause,
            resume,
            stop,
            seek,
            setVolume,
            toggleMute,
            skip,
            setPlaybackRate,
            audioRef,
            addToQueue,
            addTracksToQueue,
            removeFromQueue,
            clearQueue,
            playNext,
            playPrevious,
            playQueueIndex,
            reorderQueue,
            openDriveMode,
            closeDriveMode,
        }),
        [
            queueState,
            play,
            pause,
            resume,
            stop,
            seek,
            setVolume,
            toggleMute,
            skip,
            setPlaybackRate,
            addToQueue,
            addTracksToQueue,
            removeFromQueue,
            clearQueue,
            playNext,
            playPrevious,
            playQueueIndex,
            reorderQueue,
            openDriveMode,
            closeDriveMode,
        ]
    );

    return (
        <AudioQueueContext.Provider value={queueContextValue}>
            <AudioTimeContext.Provider value={timeState}>
                {children}
                {/* Global audio element - hidden but always mounted */}
                <audio ref={audioRef} style={{ display: 'none' }} />
            </AudioTimeContext.Provider>
        </AudioQueueContext.Provider>
    );
}
