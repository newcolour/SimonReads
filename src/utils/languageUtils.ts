import type { PodcastStyle } from '../types';

export type { PodcastStyle };

export interface LanguageConfig {
    name: string;       // Canonical display/LLM language name, e.g. 'English', 'Italian'
    code: string;       // 2-letter ISO code for Google TTS & readAloudLanguage, e.g. 'en', 'it'
    locale: string;     // BCP-47 locale for Browser/Native TTS, e.g. 'en-US', 'it-IT'
    edgeVoices: {
        alex: string;     // Male host Edge-TTS neural voice
        jordan: string;   // Female host Edge-TTS neural voice
        narrator: string; // Narrator / Anchor Edge-TTS neural voice
    };
}

export const SUPPORTED_LANGUAGES: LanguageConfig[] = [
    {
        name: 'English',
        code: 'en',
        locale: 'en-US',
        edgeVoices: {
            alex: 'en-US-GuyNeural',
            jordan: 'en-US-JennyNeural',
            narrator: 'en-US-AriaNeural',
        },
    },
    {
        name: 'Italian',
        code: 'it',
        locale: 'it-IT',
        edgeVoices: {
            alex: 'it-IT-DiegoNeural',
            jordan: 'it-IT-ElsaNeural',
            narrator: 'it-IT-IsabellaNeural',
        },
    },
    {
        name: 'Spanish',
        code: 'es',
        locale: 'es-ES',
        edgeVoices: {
            alex: 'es-ES-AlvaroNeural',
            jordan: 'es-ES-ElviraNeural',
            narrator: 'es-ES-ElviraNeural',
        },
    },
    {
        name: 'French',
        code: 'fr',
        locale: 'fr-FR',
        edgeVoices: {
            alex: 'fr-FR-HenriNeural',
            jordan: 'fr-FR-DeniseNeural',
            narrator: 'fr-FR-DeniseNeural',
        },
    },
    {
        name: 'German',
        code: 'de',
        locale: 'de-DE',
        edgeVoices: {
            alex: 'de-DE-ConradNeural',
            jordan: 'de-DE-KatjaNeural',
            narrator: 'de-DE-KatjaNeural',
        },
    },
    {
        name: 'Portuguese',
        code: 'pt',
        locale: 'pt-BR',
        edgeVoices: {
            alex: 'pt-BR-AntonioNeural',
            jordan: 'pt-BR-FranciscaNeural',
            narrator: 'pt-BR-FranciscaNeural',
        },
    },
    {
        name: 'Dutch',
        code: 'nl',
        locale: 'nl-NL',
        edgeVoices: {
            alex: 'nl-NL-MaartenNeural',
            jordan: 'nl-NL-FennaNeural',
            narrator: 'nl-NL-ColetteNeural',
        },
    },
    {
        name: 'Russian',
        code: 'ru',
        locale: 'ru-RU',
        edgeVoices: {
            alex: 'ru-RU-DmitryNeural',
            jordan: 'ru-RU-SvetlanaNeural',
            narrator: 'ru-RU-SvetlanaNeural',
        },
    },
    {
        name: 'Chinese',
        code: 'zh',
        locale: 'zh-CN',
        edgeVoices: {
            alex: 'zh-CN-YunxiNeural',
            jordan: 'zh-CN-XiaoxiaoNeural',
            narrator: 'zh-CN-XiaoyiNeural',
        },
    },
    {
        name: 'Japanese',
        code: 'ja',
        locale: 'ja-JP',
        edgeVoices: {
            alex: 'ja-JP-KeitaNeural',
            jordan: 'ja-JP-NanamiNeural',
            narrator: 'ja-JP-NanamiNeural',
        },
    },
];

/**
 * Resolve a language name ('Italian'), ISO code ('it'), or BCP-47 locale ('it-IT')
 * to its canonical LanguageConfig. Falls back to English if unrecognized.
 */
export function getLanguageConfig(input?: string): LanguageConfig {
    if (!input) {
        return SUPPORTED_LANGUAGES[0];
    }

    const normalized = input.trim().toLowerCase();
    const baseCode = normalized.split(/[-_]/)[0];

    const matched = SUPPORTED_LANGUAGES.find(
        (lang) =>
            lang.name.toLowerCase() === normalized ||
            lang.code.toLowerCase() === normalized ||
            lang.locale.toLowerCase() === normalized ||
            lang.code.toLowerCase() === baseCode
    );

    return matched || SUPPORTED_LANGUAGES[0];
}

export function languageNameToCode(input?: string): string {
    return getLanguageConfig(input).code;
}

export function languageCodeToName(input?: string): string {
    return getLanguageConfig(input).name;
}

export const EDGE_VOICE_PREVIEW_SAMPLES: Record<string, string> = {
    en: 'Good morning! Here is a preview of your selected Edge Neural reading voice.',
    it: 'Buongiorno! Questa è un’anteprima della voce neurale selezionata per la lettura.',
    es: '¡Buenos días! Esta es una vista previa de la voz neuronal seleccionada para la lectura.',
    fr: 'Bonjour ! Voici un aperçu de la voix neurale sélectionnée pour la lecture.',
    de: 'Guten Morgen! Dies ist eine Vorschau auf die ausgewählte neuronale Lesestimme.',
    pt: 'Bom dia! Esta é uma prévia da voz neural selecionada para leitura.',
    nl: 'Goedemorgen! Dit is een voorbeeld van de geselecteerde neurale voorleesstem.',
    ru: 'Доброе утро! Это предварительный просмотр выбранного нейронного голоса для чтения.',
    zh: '早上好！这是所选神经网络朗读声音的预览。',
    ja: 'おはようございます！選択されたニューラル音声のプレビューです。',
};

/**
 * Resolve the Edge Neural voice ShortName given article/user language, explicit voice override,
 * and preferred gender.
 */
export function resolveEdgeVoice(
    languageInput?: string,
    edgeVoice?: string,
    edgeVoiceGender?: 'auto' | 'female' | 'male'
): string {
    if (edgeVoice && edgeVoice !== 'auto') {
        return edgeVoice;
    }
    const langConfig = getLanguageConfig(languageInput);
    if (edgeVoiceGender === 'male') {
        return langConfig.edgeVoices.alex;
    }
    if (edgeVoiceGender === 'female') {
        return langConfig.edgeVoices.jordan;
    }
    return langConfig.edgeVoices.narrator;
}

const LATIN_STOPWORDS: Record<string, Set<string>> = {
    en: new Set([
        'the', 'and', 'is', 'are', 'was', 'were', 'have', 'has', 'with', 'for',
        'that', 'this', 'from', 'they', 'not', 'you', 'what', 'which', 'will', 'would',
    ]),
    it: new Set([
        'che', 'non', 'per', 'una', 'sono', 'della', 'delle', 'degli', 'nel', 'nella',
        'anche', 'questo', 'questa', 'come', 'più', 'stato', 'essere', 'hanno', 'alla', 'sulla',
    ]),
    es: new Set([
        'que', 'los', 'las', 'una', 'por', 'para', 'con', 'está', 'son', 'del',
        'pero', 'más', 'como', 'este', 'esta', 'también', 'sobre', 'entre', 'desde', 'muy',
    ]),
    fr: new Set([
        'les', 'des', 'une', 'est', 'sont', 'dans', 'pour', 'pas', 'que', 'qui',
        'avec', 'sur', 'mais', 'plus', 'cette', 'nous', 'vous', 'aux', 'être', 'elle',
    ]),
    de: new Set([
        'der', 'die', 'das', 'und', 'ist', 'sind', 'mit', 'für', 'auf', 'von',
        'ein', 'eine', 'nicht', 'sich', 'als', 'auch', 'dem', 'des', 'den', 'werden',
    ]),
    pt: new Set([
        'que', 'não', 'uma', 'para', 'com', 'por', 'dos', 'das', 'são', 'está',
        'mais', 'como', 'mas', 'foi', 'isso', 'pelo', 'pela', 'sobre', 'entre', 'também',
    ]),
    nl: new Set([
        'het', 'een', 'van', 'voor', 'met', 'zijn', 'dat', 'die', 'niet', 'ook',
        'maar', 'naar', 'uit', 'bij', 'als', 'door', 'over', 'wordt', 'hebben', 'deze',
    ]),
};

/**
 * Detect the language of article prose from character script and stopword frequencies,
 * falling back to `fallbackLang` (default English) when confidence is low.
 */
export function detectLanguageFromText(text: string, fallbackLang?: string): LanguageConfig {
    const fallback = getLanguageConfig(fallbackLang);
    if (!text) return fallback;

    const sample = text.slice(0, 3000);

    // Non-Latin script checks first
    if (/[\u3040-\u30FF]/.test(sample)) {
        return getLanguageConfig('ja');
    }
    if (/[\u4E00-\u9FFF]/.test(sample)) {
        return getLanguageConfig('zh');
    }
    if (/[\u0400-\u04FF]/.test(sample)) {
        return getLanguageConfig('ru');
    }

    const words = sample.toLowerCase().match(/[a-z\u00C0-\u024F]+/g);
    if (!words || words.length === 0) {
        return fallback;
    }

    const scores: Record<string, number> = {};
    for (const code of Object.keys(LATIN_STOPWORDS)) {
        scores[code] = 0;
    }

    for (const word of words) {
        for (const [code, stopSet] of Object.entries(LATIN_STOPWORDS)) {
            if (stopSet.has(word)) {
                scores[code]++;
            }
        }
    }

    let bestCode = '';
    let bestScore = 0;
    let runnerUpScore = 0;

    for (const [code, score] of Object.entries(scores)) {
        if (score > bestScore) {
            runnerUpScore = bestScore;
            bestScore = score;
            bestCode = code;
        } else if (score > runnerUpScore) {
            runnerUpScore = score;
        }
    }

    if (bestCode && bestScore >= 3 && bestScore > runnerUpScore) {
        return getLanguageConfig(bestCode);
    }

    return fallback;
}

