import { AppSettings, PodcastStyle, SummaryLength, SummaryTone } from '../types';
import { TTSService } from './ttsService';
import { safeFetch } from '../utils/fetchUtils';
import { getLanguageConfig } from '../utils/languageUtils';

export interface PodcastGenerationOptions {
    articleTitle: string;
    articleContent: string;
    settings: AppSettings;
    style?: PodcastStyle;
    length?: SummaryLength;
    tone?: SummaryTone;
    language?: string;
    customPrompt?: string;
    onProgress?: (progress: number, status: string) => void;
}

export interface GeneratedPodcast {
    script: string;
    audioUrl?: string;
    duration?: number;
    style?: PodcastStyle;
    length?: SummaryLength;
    tone?: SummaryTone;
    language?: string;
}

const PODCAST_LENGTH_INSTRUCTIONS: Record<SummaryLength, string> = {
    short: 'TARGET LENGTH: Short episode (~1-2 minutes of speech, roughly 200-300 words). Focus tightly on the top takeaways.',
    medium: 'TARGET LENGTH: Medium episode (~3-4 minutes of speech, roughly 450-650 words). Cover the main points and helpful context.',
    long: 'TARGET LENGTH: Long episode (~5-7 minutes of speech, roughly 800-1100 words). Provide an in-depth exploration of all key details, implications, and nuances.'
};

const PODCAST_TONE_INSTRUCTIONS: Record<SummaryTone, string> = {
    neutral: 'TONE: Balanced, objective, clear, and informative.',
    formal: 'TONE: Formal, authoritative, structured, and journalistic.',
    witty: 'TONE: Conversational, witty, lively, and entertaining while staying accurate.',
    critical: 'TONE: Analytical and questioning, examining underlying assumptions and implications.',
    eli5: 'TONE: Accessible and approachable, explaining complex concepts simply as if to a smart beginner.'
};

const PODCAST_STYLE_PROMPTS: Record<PodcastStyle, string> = {
    'summary': `Create a podcast-style solo summary of this article/briefing. Write it as a single podcast host explaining the key points directly to listeners. Keep it engaging and well-paced.

Start with a brief, natural intro in the target language and end with a concise outro.

IMPORTANT: Write ONLY the spoken words. Do NOT include:
- Stage directions like [intro music] or (sound effect)
- Markdown formatting (no *, #, or other symbols)
- Any instructions or meta-commentary
Just write what should be spoken aloud.`,

    'discussion': `Create a podcast-style discussion about this article/briefing as if two hosts named "Alex" and "Jordan" are having an engaging conversation. Format every speaking turn on its own line starting with the speaker label in English:

Alex: [opening remark]
Jordan: [response]

The discussion should explore different angles of the topic, with Alex and Jordan asking each other questions and sharing insights.

IMPORTANT: Write ONLY the spoken dialogue. Do NOT include:
- Stage directions like [intro music] or (sound effect)
- Markdown formatting (no *, #, or other symbols)
- Any instructions or meta-commentary
Always keep the exact labels "Alex:" and "Jordan:" in English before each turn so the audio player can assign voices, while writing all spoken dialogue after the colon in the target language.`,

    'news-brief': `Create a professional news brief podcast segment about this article/briefing in the style of a morning broadcast. Keep it structured, factual, and authoritative.

Open with a crisp broadcast greeting in the target language, present the key facts and context clearly, and close with why the story matters.

IMPORTANT: Write ONLY the spoken words. Do NOT include:
- Stage directions like [intro music] or (sound effect)
- Markdown formatting (no *, #, or other symbols)
- Any instructions or meta-commentary
Just write what the news anchor should say.`
};

function resolveGenerationParams(options: PodcastGenerationOptions) {
    const { settings } = options;
    const style: PodcastStyle = options.style || settings.podcastStyle || 'summary';
    const length: SummaryLength = options.length || settings.podcastLength || 'medium';
    const tone: SummaryTone = options.tone || settings.podcastTone || settings.summaryTone || 'neutral';
    const langConfig = getLanguageConfig(
        options.language || settings.podcastLanguage || settings.summaryLanguage || settings.readAloudLanguage
    );
    const customPrompt = (options.customPrompt ?? settings.podcastCustomPrompt ?? '').trim();

    return {
        style,
        length,
        tone,
        language: langConfig.name,
        languageCode: langConfig.code,
        customPrompt,
    };
}

/**
 * Service for generating AI podcast-style audio from articles.
 */
export class AIPodcastService {
    /**
     * Generate a podcast script from article content
     */
    static async generateScript(
        options: PodcastGenerationOptions
    ): Promise<string> {
        const { articleTitle, articleContent, settings, onProgress } = options;
        const { style, length, tone, language, customPrompt } = resolveGenerationParams(options);

        onProgress?.(10, `Generating ${language} script...`);

        const stylePrompt = PODCAST_STYLE_PROMPTS[style];
        const lengthInstruction = PODCAST_LENGTH_INSTRUCTIONS[length];
        const toneInstruction = PODCAST_TONE_INSTRUCTIONS[tone];
        const languageInstruction = `TARGET LANGUAGE: You MUST write the entire spoken podcast script in ${language}. Even if the source material is written in a different language, translate and adapt all spoken content into natural, idiomatic ${language}.${style === 'discussion' ? ' Keep only the speaker labels "Alex:" and "Jordan:" untranslated before each line so voice assignment works properly.' : ''}`;
        const customInstruction = customPrompt ? `\nCUSTOM INSTRUCTIONS: ${customPrompt}` : '';

        const prompt = `${stylePrompt}

${lengthInstruction}
${toneInstruction}
${languageInstruction}${customInstruction}

Title / Topic: ${articleTitle}

Source Content:
${articleContent.substring(0, 30000)}

Please generate the podcast script in ${language} now:`;

        try {
            const script = await this.callAI(prompt, settings);
            onProgress?.(50, 'Script generated');
            return script;
        } catch (error) {
            console.error('Failed to generate podcast script:', error);
            throw new Error('Failed to generate podcast script');
        }
    }

    /**
     * Generate audio from a script using TTS
     */
    static async generateAudio(
        script: string,
        settings: AppSettings,
        onProgress?: (progress: number, status: string) => void
    ): Promise<void> {
        onProgress?.(60, 'Generating audio...');

        const languageCode = getLanguageConfig(
            settings.podcastLanguage || settings.summaryLanguage || settings.readAloudLanguage
        ).code;

        // Use TTS service to speak the script
        // This will use the appropriate TTS engine based on platform
        await TTSService.speak({
            text: script,
            language: languageCode,
            playbackRate: 1.0,
            onEnd: () => {
                onProgress?.(100, 'Complete');
            },
            onError: (error) => {
                console.error('TTS error:', error);
            }
        });

        onProgress?.(80, 'Playing audio...');

        return new Promise((resolve) => {
            // The audio will play automatically
            // We'll resolve when it ends (handled by onEnd callback)
            resolve();
        });
    }

    /**
     * Generate a complete podcast from article
     */
    static async generatePodcast(
        options: PodcastGenerationOptions
    ): Promise<GeneratedPodcast> {
        const { onProgress } = options;
        const { style, length, tone, language } = resolveGenerationParams(options);

        // Step 1: Generate the script
        const script = await this.generateScript(options);

        // Step 2: The audio can be played separately
        // We return the script so the UI can display it
        onProgress?.(100, 'Ready');

        return {
            script,
            duration: this.estimateDuration(script),
            style,
            length,
            tone,
            language
        };
    }

    /**
     * Estimate audio duration from script length
     */
    private static estimateDuration(script: string): number {
        // Average speaking rate is about 150 words per minute
        const wordCount = script.split(/\s+/).length;
        return Math.ceil((wordCount / 150) * 60); // Duration in seconds
    }

    /**
     * Call AI provider to generate script
     */
    private static async callAI(prompt: string, settings: AppSettings): Promise<string> {
        const provider = settings.aiProvider || 'gemini';

        switch (provider) {
            case 'gemini':
                return this.callGemini(prompt, settings);
            case 'openai':
                return this.callOpenAI(prompt, settings);
            case 'claude':
                return this.callClaude(prompt, settings);
            case 'ollama':
                return this.callOllama(prompt, settings);
            default:
                throw new Error(`Unsupported AI provider: ${provider}`);
        }
    }

    private static async callGemini(prompt: string, settings: AppSettings): Promise<string> {
        const apiKey = settings.geminiApiKey;
        if (!apiKey) throw new Error('Gemini API key not configured');

        const model = settings.geminiModel || 'gemini-2.5-flash';
        const response = await safeFetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: {
                        temperature: 0.8, // Higher for more creative output
                        maxOutputTokens: 4096
                    }
                })
            }
        );

        if (!response.ok) throw new Error('Gemini API request failed');
        const data = await response.json();
        const parts = data.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
            return parts.map((p: any) => p.text || '').join('');
        }
        return '';
    }

    private static async callOpenAI(prompt: string, settings: AppSettings): Promise<string> {
        const apiKey = settings.openaiApiKey;
        if (!apiKey) throw new Error('OpenAI API key not configured');

        const response = await safeFetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: settings.openaiModel || 'gpt-4o-mini',
                messages: [{ role: 'user', content: prompt }],
                temperature: 0.8,
                max_tokens: 4096
            })
        });

        if (!response.ok) throw new Error('OpenAI API request failed');
        const data = await response.json();
        return data.choices?.[0]?.message?.content || '';
    }

    private static async callClaude(prompt: string, settings: AppSettings): Promise<string> {
        const apiKey = settings.claudeApiKey;
        if (!apiKey) throw new Error('Claude API key not configured');
        const model = settings.claudeModel || 'claude-3-haiku-20240307';

        const response = await safeFetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01',
                'content-type': 'application/json',
                'anthropic-dangerous-direct-browser-access': 'true'
            },
            body: JSON.stringify({
                model,
                max_tokens: 4096,
                temperature: 0.8,
                messages: [{ role: 'user', content: prompt }]
            })
        });

        if (!response.ok) throw new Error('Claude API request failed');
        const data = await response.json();
        return data.content?.[0]?.text || '';
    }

    private static async callOllama(prompt: string, settings: AppSettings): Promise<string> {
        const baseUrl = settings.ollamaUrl || 'http://localhost:11434';
        const model = settings.ollamaModel || 'llama3';

        const response = await safeFetch(`${baseUrl}/api/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model,
                prompt,
                stream: false,
                options: { temperature: 0.8 }
            })
        });

        if (!response.ok) throw new Error('Ollama request failed');
        const data = await response.json();
        return data.response || '';
    }
}
