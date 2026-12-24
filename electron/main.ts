import { app, BrowserWindow, ipcMain, nativeTheme, net, session, Menu } from 'electron';
import path from 'path';
import fs from 'fs';

// Node 18 / Electron undici polyfill for JSDOM
if (typeof global.File === 'undefined') {
  global.File = class File extends Blob {
    name: string;
    lastModified: number;
    constructor(fileBits: BlobPart[], fileName: string, options?: FilePropertyBag) {
      super(fileBits, options);
      this.name = fileName;
      this.lastModified = options?.lastModified || Date.now();
    }
  } as any;
}

import * as cheerio from 'cheerio';
import crypto from 'crypto';
// Node 18 / Electron 27 main process does not expose Web Crypto API as globalThis.crypto
// (required by msedge-tts Sec-MS-GEC SHA-256 hashing)
if (typeof (globalThis as any).crypto === 'undefined') {
  (globalThis as any).crypto = crypto.webcrypto;
}
import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';

// Defer email scheduler import to after window is ready
let emailSchedulerModule: typeof import('./emailScheduler') | null = null;
const getEmailScheduler = async () => {
  if (!emailSchedulerModule) {
    emailSchedulerModule = await import('./emailScheduler');
  }
  return emailSchedulerModule;
};

// Storage paths: keep legacy DATA_FILE read-only for v4 compatibility; write compact split configs in v5
const DATA_FILE = path.join(app.getPath('userData'), 'data.json');
const CONFIG_FILES: Record<string, string> = {
  settings: path.join(app.getPath('userData'), 'settings.json'),
  feeds: path.join(app.getPath('userData'), 'feeds.json'),
};
const configCache = new Map<string, any>();

async function readConfigAsync(key: string): Promise<any> {
  if (configCache.has(key)) {
    return configCache.get(key);
  }
  const filePath = CONFIG_FILES[key];
  if (!filePath) return null;
  try {
    const raw = await fs.promises.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    configCache.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

async function writeConfigAsync(key: string, value: any): Promise<boolean> {
  const filePath = CONFIG_FILES[key];
  if (!filePath) return false;
  configCache.set(key, value);
  try {
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.promises.writeFile(tmpPath, JSON.stringify(value), 'utf-8');
    await fs.promises.rename(tmpPath, filePath);
    return true;
  } catch (e) {
    console.error(`Error writing config ${key}:`, e);
    return false;
  }
}

ipcMain.handle('read-config', async (_event, key: string) => {
  return readConfigAsync(key);
});

ipcMain.handle('write-config', async (_event, { key, value }: { key: string; value: any }) => {
  return writeConfigAsync(key, value);
});

// Helper to read legacy v4 data.json (used only for non-destructive v4->v5 migration or v4 fallback)
function readData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
    }
  } catch (e) {
    console.error('Error reading data:', e);
  }
  return {};
}

// Helper to write legacy v4 data
function writeData(data: any) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data));
  } catch (e) {
    console.error('Error writing data:', e);
  }
}

// IPC Handlers
ipcMain.on('read-data-sync', (event) => {
  event.returnValue = readData();
});

ipcMain.on('write-data-sync', (event, arg) => {
  const { key, value } = arg;
  const currentData = readData();
  currentData[key] = value;
  writeData(currentData);
  event.returnValue = true;
});

// Async read data handler for better performance
ipcMain.handle('read-data', async () => {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const data = await fs.promises.readFile(DATA_FILE, 'utf-8');
      return JSON.parse(data);
    }
  } catch (e) {
    console.error('Error reading data async:', e);
  }
  return {};
});

// Simple ping handler for testing IPC
ipcMain.handle('ping', async () => {
  console.log('🏓 Ping received!');
  return 'pong';
});

// In-memory LRU cache for proxied images (max 80 images or 25 MB)
const IMAGE_CACHE_MAX_ENTRIES = 80;
const IMAGE_CACHE_MAX_BYTES = 25 * 1024 * 1024;
const imageProxyCache = new Map<string, { dataUrl: string; sizeBytes: number }>();
let imageProxyCacheBytes = 0;

// Image proxy handler - fetches images with proper headers to bypass hotlink protection
ipcMain.handle('proxy-image', async (_event, imageUrl: string, refererUrl?: string) => {
  try {
    const cached = imageProxyCache.get(imageUrl);
    if (cached) {
      // Promote to most-recently-used
      imageProxyCache.delete(imageUrl);
      imageProxyCache.set(imageUrl, cached);
      return { success: true, dataUrl: cached.dataUrl };
    }

    // Derive Referer: prefer provided article origin, then NYT origin for nyt.com CDNs, else image origin
    const urlObj = new URL(imageUrl);
    let referer = `${urlObj.protocol}//${urlObj.hostname}/`;
    if (refererUrl) {
      try {
        const refObj = new URL(refererUrl);
        if (refObj.protocol === 'http:' || refObj.protocol === 'https:') {
          referer = `${refObj.protocol}//${refObj.hostname}/`;
        }
      } catch {
        // Fallback below
      }
    } else if (urlObj.hostname.endsWith('nyt.com')) {
      referer = 'https://www.nytimes.com/';
    }

    return new Promise((resolve) => {
      let settled = false;
      const settle = (result: { success: boolean; dataUrl?: string; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        resolve(result);
      };

      const request = net.request({
        url: imageUrl,
        method: 'GET',
        redirect: 'follow',
        session: session.defaultSession,
        credentials: 'include',
      });

      const timeoutId = setTimeout(() => {
        try {
          request.abort();
        } catch {
          // Ignore abort errors
        }
        settle({ success: false, error: 'Image proxy request timed out' });
      }, 15000);

      request.setHeader('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
      request.setHeader('Referer', referer);
      request.setHeader('Accept', 'image/webp,image/apng,image/*,*/*;q=0.8');

      const chunks: Buffer[] = [];

      request.on('response', (response) => {
        const statusCode = response.statusCode || 0;
        if (statusCode < 200 || statusCode >= 300) {
          response.on('data', () => {});
          response.on('end', () => settle({ success: false, error: `HTTP ${statusCode}` }));
          response.on('error', () => settle({ success: false, error: `HTTP ${statusCode}` }));
          return;
        }

        const rawContentType = response.headers['content-type'];
        const contentTypeHeader = (Array.isArray(rawContentType) ? rawContentType[0] : rawContentType) || 'image/jpeg';
        const contentType = contentTypeHeader.split(';')[0].trim().toLowerCase() || 'image/jpeg';

        if (
          contentType === 'text/html' ||
          contentType === 'text/plain' ||
          contentType === 'application/json'
        ) {
          response.on('data', () => {});
          response.on('end', () => settle({ success: false, error: `Invalid image content-type: ${contentType}` }));
          response.on('error', () => settle({ success: false, error: `Invalid image content-type: ${contentType}` }));
          return;
        }

        response.on('data', (chunk) => {
          chunks.push(chunk);
        });

        response.on('end', () => {
          const buffer = Buffer.concat(chunks);
          if (buffer.length === 0) {
            settle({ success: false, error: 'Empty image response' });
            return;
          }

          const base64 = buffer.toString('base64');
          const dataUrl = `data:${contentType};base64,${base64}`;
          const sizeBytes = dataUrl.length;

          if (sizeBytes > 0 && sizeBytes < 5 * 1024 * 1024) {
            imageProxyCache.set(imageUrl, { dataUrl, sizeBytes });
            imageProxyCacheBytes += sizeBytes;

            while (
              imageProxyCache.size > IMAGE_CACHE_MAX_ENTRIES ||
              imageProxyCacheBytes > IMAGE_CACHE_MAX_BYTES
            ) {
              const oldestKey = imageProxyCache.keys().next().value;
              if (!oldestKey) break;
              const evicted = imageProxyCache.get(oldestKey);
              if (evicted) imageProxyCacheBytes -= evicted.sizeBytes;
              imageProxyCache.delete(oldestKey);
            }
          }

          settle({ success: true, dataUrl });
        });

        response.on('error', (err: Error) => {
          settle({ success: false, error: String(err) });
        });
      });

      request.on('error', (err: Error) => {
        settle({ success: false, error: String(err) });
      });

      request.end();
    });
  } catch (error) {
    console.error('Image proxy error:', error);
    return { success: false, error: String(error) };
  }
});

// Lazy-load google-tts-api for better startup performance
let googleTTSModule: typeof import('google-tts-api') | null = null;
const getGoogleTTS = async () => {
  if (!googleTTSModule) {
    googleTTSModule = await import('google-tts-api');
  }
  return googleTTSModule;
};

// TTS Proxy Handler
ipcMain.handle('fetch-tts', async (event, { text, lang }) => {
  console.log('TTS Proxy: Received request for text length:', text.length, 'lang:', lang);
  try {
    const googleTTS = await getGoogleTTS();
    const results = await googleTTS.getAllAudioBase64(text, {
      lang: lang || 'en',
      slow: false,
      host: 'https://translate.google.com',
      timeout: 20000,
      splitPunct: '.!?',
    });
    const base64List = results.map((result: { base64: string }) => result.base64);
    console.log('TTS Proxy: Successfully retrieved audio segments:', base64List.length);
    return base64List;
  } catch (error) {
    console.error('TTS Proxy Error:', error);
    throw error;
  }
});

// Lazy-load msedge-tts for Edge Neural TTS (pure Node, no Python CLI dependency)
let msEdgeTTSModule: typeof import('msedge-tts') | null = null;
const getMsEdgeTTS = async () => {
  if (!msEdgeTTSModule) {
    msEdgeTTSModule = await import('msedge-tts');
  }
  return msEdgeTTSModule;
};

/**
 * Strip XML-invalid control characters and escape XML entities before passing text to msedge-tts SSML.
 */
const escapeSSMLText = (text: string): string => {
  return String(text || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .trim();
};

const ALLOWED_EDGE_PITCHES = new Set(['-10Hz', '-5Hz', '+0Hz', '+5Hz', '+10Hz']);

const formatEdgeVoiceDisplayName = (shortName: string): string => {
  const withoutLocale = shortName.replace(/^[a-z]{2,}-[A-Z]{2,}-/, '');
  if (withoutLocale.endsWith('MultilingualNeural')) {
    const base = withoutLocale.slice(0, -'MultilingualNeural'.length);
    return `${base} (Multilingual)`;
  }
  return withoutLocale.replace(/Neural$/, '');
};

const SUPPLEMENTAL_EDGE_VOICES = [
  {
    shortName: 'it-IT-GiuseppeMultilingualNeural',
    displayName: 'Giuseppe (Multilingual)',
    gender: 'Male' as const,
    locale: 'it-IT',
    langCode: 'it',
    personalities: ['Warm', 'Expressive'],
    isMultilingual: true,
  },
  {
    shortName: 'it-IT-ElsaNeural',
    displayName: 'Elsa',
    gender: 'Female' as const,
    locale: 'it-IT',
    langCode: 'it',
    personalities: ['Friendly', 'Clear'],
    isMultilingual: false,
  },
];

const FALLBACK_EDGE_VOICES = [
  {
    shortName: 'en-US-AndrewMultilingualNeural',
    displayName: 'Andrew (Multilingual)',
    gender: 'Male' as const,
    locale: 'en-US',
    langCode: 'en',
    personalities: ['Warm', 'Confident', 'Authentic'],
    isMultilingual: true,
  },
  {
    shortName: 'en-US-AvaMultilingualNeural',
    displayName: 'Ava (Multilingual)',
    gender: 'Female' as const,
    locale: 'en-US',
    langCode: 'en',
    personalities: ['Expressive', 'Caring', 'Friendly'],
    isMultilingual: true,
  },
  {
    shortName: 'en-US-BrianMultilingualNeural',
    displayName: 'Brian (Multilingual)',
    gender: 'Male' as const,
    locale: 'en-US',
    langCode: 'en',
    personalities: ['Approachable', 'Casual', 'Sincere'],
    isMultilingual: true,
  },
  {
    shortName: 'en-US-EmmaMultilingualNeural',
    displayName: 'Emma (Multilingual)',
    gender: 'Female' as const,
    locale: 'en-US',
    langCode: 'en',
    personalities: ['Cheerful', 'Clear', 'Conversational'],
    isMultilingual: true,
  },
  ...SUPPLEMENTAL_EDGE_VOICES,
  {
    shortName: 'en-US-AriaNeural',
    displayName: 'Aria',
    gender: 'Female' as const,
    locale: 'en-US',
    langCode: 'en',
    personalities: ['Positive', 'Confident'],
    isMultilingual: false,
  },
  {
    shortName: 'en-US-GuyNeural',
    displayName: 'Guy',
    gender: 'Male' as const,
    locale: 'en-US',
    langCode: 'en',
    personalities: ['Passion'],
    isMultilingual: false,
  },
  {
    shortName: 'en-US-JennyNeural',
    displayName: 'Jenny',
    gender: 'Female' as const,
    locale: 'en-US',
    langCode: 'en',
    personalities: ['Friendly', 'Considerate', 'Comfort'],
    isMultilingual: false,
  },
  {
    shortName: 'it-IT-IsabellaNeural',
    displayName: 'Isabella',
    gender: 'Female' as const,
    locale: 'it-IT',
    langCode: 'it',
    personalities: ['Friendly', 'Positive'],
    isMultilingual: false,
  },
  {
    shortName: 'it-IT-DiegoNeural',
    displayName: 'Diego',
    gender: 'Male' as const,
    locale: 'it-IT',
    langCode: 'it',
    personalities: ['Friendly', 'Positive'],
    isMultilingual: false,
  },
];

// Edge-TTS Handler - Uses Microsoft Edge's neural voices via msedge-tts
ipcMain.handle('fetch-edge-tts', async (_event, { text, voice, rate, pitch }) => {
  console.log('Edge-TTS: Received request for text length:', text?.length || 0, 'voice:', voice, 'rate:', rate, 'pitch:', pitch);

  const escapedText = escapeSSMLText(text);
  if (!escapedText) {
    throw new Error('Edge-TTS received empty text');
  }

  const targetVoice = voice || 'en-US-AriaNeural';
  // Microsoft closes the WebSocket if non-zero pitch is passed to Multilingual neural voices
  const isMultilingual = targetVoice.includes('Multilingual');
  const parsedRate = typeof rate === 'number' && Number.isFinite(rate) ? rate : 1.0;
  const clampedRate = Math.min(2.0, Math.max(0.5, parsedRate));
  const rateDeltaPct = Math.round((clampedRate - 1) * 100);
  const ssmlRate = rateDeltaPct >= 0 ? `+${rateDeltaPct}%` : `${rateDeltaPct}%`;
  const ssmlPitch = !isMultilingual && typeof pitch === 'string' && ALLOWED_EDGE_PITCHES.has(pitch) ? pitch : '+0Hz';

  const { MsEdgeTTS, OUTPUT_FORMAT } = await getMsEdgeTTS();
  const MAX_ATTEMPTS = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const tts = new MsEdgeTTS({ connectionTimeoutMs: 12000, synthesisTimeoutMs: 30000 });

    try {
      await tts.setMetadata(targetVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(escapedText, { rate: ssmlRate, pitch: ssmlPitch });

      const audioBuffer = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let settled = false;

        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          if (err) {
            reject(err);
            return;
          }
          resolve(Buffer.concat(chunks));
        };

        audioStream.on('data', (chunk: Buffer | Uint8Array) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        audioStream.on('end', () => finish());
        audioStream.on('error', (err: Error) => finish(err instanceof Error ? err : new Error(String(err))));
        audioStream.on('close', () => {
          if (!settled) {
            if (chunks.length > 0) {
              finish();
            } else {
              finish(new Error('Edge-TTS stream closed before audio data arrived'));
            }
          }
        });
      });

      if (!audioBuffer || audioBuffer.length === 0) {
        throw new Error('Edge-TTS produced an empty audio buffer');
      }

      console.log('Edge-TTS: Successfully generated audio, size:', audioBuffer.length);
      return audioBuffer.toString('base64');
    } catch (error) {
      lastError = error;
      if (attempt < MAX_ATTEMPTS) {
        console.warn(`Edge-TTS attempt ${attempt}/${MAX_ATTEMPTS} failed, retrying:`, error instanceof Error ? error.message : error);
        await new Promise((r) => setTimeout(r, 250));
      } else {
        console.error('Edge-TTS Error:', error);
      }
    } finally {
      try {
        tts.close();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  throw lastError;
});

// List available Edge-TTS voices with gender & personality metadata
ipcMain.handle('list-edge-tts-voices', async () => {
  const { MsEdgeTTS } = await getMsEdgeTTS();
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 10000 });

  try {
    const rawVoices = await tts.getVoices();
    const voiceMap = new Map<string, {
      shortName: string;
      displayName: string;
      gender: 'Female' | 'Male';
      locale: string;
      langCode: string;
      personalities: string[];
      isMultilingual: boolean;
    }>();

    for (const v of rawVoices) {
      const shortName = v.ShortName || v.Name;
      if (!shortName) continue;
      const locale = v.Locale || '';
      const langCode = locale.split('-')[0].toLowerCase() || 'en';
      const rawPersonalities = (v as any).VoiceTag?.VoicePersonalities;
      const personalities = Array.isArray(rawPersonalities)
        ? rawPersonalities.filter((p: unknown): p is string => typeof p === 'string' && p.length > 0)
        : [];
      voiceMap.set(shortName, {
        shortName,
        displayName: formatEdgeVoiceDisplayName(shortName),
        gender: v.Gender === 'Male' ? 'Male' : 'Female',
        locale,
        langCode,
        personalities,
        isMultilingual: shortName.includes('Multilingual'),
      });
    }

    for (const sup of SUPPLEMENTAL_EDGE_VOICES) {
      if (!voiceMap.has(sup.shortName)) {
        voiceMap.set(sup.shortName, sup);
      }
    }

    const voices = Array.from(voiceMap.values()).sort((a, b) =>
      a.displayName.localeCompare(b.displayName)
    );
    console.log('Edge-TTS: Found', voices.length, 'voices');
    return voices;
  } catch (error) {
    console.error('Edge-TTS voice list error:', error);
    return [...FALLBACK_EDGE_VOICES].sort((a, b) => a.displayName.localeCompare(b.displayName));
  } finally {
    try {
      tts.close();
    } catch {
      // Ignore cleanup errors
    }
  }
});

// Open external link handler
ipcMain.handle('open-external', async (event, url: string) => {
  console.log('Open external URL:', url);
  try {
    const { shell } = require('electron');
    await shell.openExternal(url);
    return true;
  } catch (err: unknown) {
    console.error('Failed to open external link:', err);
    throw err;
  }
});

// Open YouTube in a popup window (bypasses embed restrictions)
let youtubeWindow: BrowserWindow | null = null;

ipcMain.handle('open-youtube-popup', async (event, videoId: string) => {
  console.log('Opening YouTube popup for video:', videoId);

  // Close existing popup if any
  if (youtubeWindow && !youtubeWindow.isDestroyed()) {
    youtubeWindow.close();
  }

  // Create popup window
  youtubeWindow = new BrowserWindow({
    width: 854,
    height: 520,
    title: 'YouTube Video',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  // Load YouTube watch page (NOT embed - embed can still be blocked)
  youtubeWindow.loadURL(`https://www.youtube.com/watch?v=${videoId}`);

  youtubeWindow.on('closed', () => {
    youtubeWindow = null;
  });

  return true;
});

// Share feed handler - uses native OS share panel
ipcMain.handle('share-feed', async (event, { title, url }: { title: string; url: string }) => {
  console.log('Share feed:', { title, url });
  try {
    const { shell, dialog } = require('electron');

    // On macOS, we can use the native share menu via shell.openExternal with mailto
    // or we can show a dialog with options
    if (process.platform === 'darwin') {
      // For macOS, we'll use shell.openExternal with different protocols
      // Show a simple dialog with share options
      const { response } = await dialog.showMessageBox(win!, {
        type: 'info',
        title: 'Share Feed',
        message: `Share "${title}"`,
        detail: url,
        buttons: ['Email', 'Copy Link', 'Cancel'],
        defaultId: 1,
        cancelId: 2
      });

      if (response === 0) {
        // Email
        const mailtoUrl = `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(`Check out this RSS feed:\n\n${title}\n${url}`)}`;
        await shell.openExternal(mailtoUrl);
      } else if (response === 1) {
        // Copy to clipboard
        const { clipboard } = require('electron');
        clipboard.writeText(`${title}\n${url}`);
        return { success: true, action: 'copied' };
      }

      return { success: true, action: response === 0 ? 'email' : 'cancelled' };
    } else {
      // For other platforms, just copy to clipboard
      const { clipboard } = require('electron');
      clipboard.writeText(`${title}\n${url}`);
      return { success: true, action: 'copied' };
    }
  } catch (err: unknown) {
    console.error('Failed to share feed:', err);
    throw err;
  }
});

// Share to Mastodon handler - shows dialog to choose Mastodon app
ipcMain.handle('share-to-mastodon', async (event, { text }: { text: string }) => {
  console.log('Share to Mastodon:', text.substring(0, 50) + '...');
  const { shell, clipboard, dialog } = require('electron');
  const { execSync } = require('child_process');
  const encodedText = encodeURIComponent(text);

  // Mastodon apps with their URL schemes and bundle identifiers
  const mastodonApps: { name: string; scheme: string; bundleId: string }[] = [
    { name: 'Ivory', scheme: `ivory://acct/post?text=${encodedText}`, bundleId: 'com.tapbots.Ivory' },
    { name: 'Ice Cubes', scheme: `icecubesapp://compose?text=${encodedText}`, bundleId: 'com.thomasricouard.IceCubesApp' },
    { name: 'Mona', scheme: `mona://post?text=${encodedText}`, bundleId: 'me.johnxnguyen.Mona' },
    { name: 'Mastonaut', scheme: `mastonaut://compose?text=${encodedText}`, bundleId: 'com.brunoph.Mastonaut' },
    { name: 'Toot!', scheme: `toot://compose?text=${encodedText}`, bundleId: 'com.DAtek.Toot' },
  ];

  // Find installed apps (macOS only)
  let installedApps: typeof mastodonApps = [];
  if (process.platform === 'darwin') {
    for (const app of mastodonApps) {
      try {
        const result = execSync(`mdfind "kMDItemCFBundleIdentifier == '${app.bundleId}'"`, { encoding: 'utf8' });
        if (result.trim().length > 0) {
          installedApps.push(app);
        }
      } catch {
        // App not found
      }
    }
  }

  // Build dialog buttons
  const buttons = installedApps.map(app => app.name);
  buttons.push('Copy to Clipboard');
  buttons.push('Cancel');

  const { response } = await dialog.showMessageBox(win!, {
    type: 'question',
    title: 'Share to Mastodon',
    message: installedApps.length > 0 ? 'Choose your Mastodon app:' : 'No Mastodon app found',
    detail: text.length > 100 ? text.substring(0, 100) + '...' : text,
    buttons: buttons,
    defaultId: 0,
    cancelId: buttons.length - 1
  });

  if (response === buttons.length - 1) {
    return { success: true, action: 'cancelled' };
  } else if (response === buttons.length - 2) {
    clipboard.writeText(text);
    return { success: true, action: 'copied' };
  } else if (response < installedApps.length) {
    const selectedApp = installedApps[response];

    // Use URL scheme for the selected app
    try {
      await shell.openExternal(selectedApp.scheme);
      return { success: true, action: 'opened' };
    } catch (err) {
      console.error(`Failed to open ${selectedApp.name}:`, err);
      clipboard.writeText(text);
      return { success: true, action: 'copied' };
    }
  }

  return { success: true, action: 'cancelled' };
});

// Search proxy handler - Uses BrowserWindow to render and extract search results
ipcMain.handle('perform-search', async (event, query: string) => {
  console.log('Search Proxy: Received query:', query);

  let searchWin: BrowserWindow | null = new BrowserWindow({
    show: false,
    width: 1024,
    height: 768,
    webPreferences: {
      offscreen: true,
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  try {
    // Use DuckDuckGo - it works better with automated browsing
    const searchUrl = `https://duckduckgo.com/?q=${encodeURIComponent(query)}&t=h_&ia=web`;

    const timeout = setTimeout(() => {
      if (searchWin && !searchWin.isDestroyed()) {
        searchWin.destroy();
        searchWin = null;
      }
    }, 15000);

    await searchWin.loadURL(searchUrl, {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
    });

    // Wait for page to render
    await new Promise(r => setTimeout(r, 3000));

    if (!searchWin || searchWin.isDestroyed()) {
      throw new Error('Search window destroyed/timeout');
    }

    // Extract search results from rendered page
    const results = await searchWin.webContents.executeJavaScript(`
      (function() {
        const results = [];
        // DuckDuckGo organic results
        const articles = document.querySelectorAll('article[data-testid="result"]');
        articles.forEach((article, i) => {
          if (i >= 5) return;
          const link = article.querySelector('a[data-testid="result-title-a"]');
          const title = article.querySelector('h2')?.textContent || link?.textContent || '';
          const url = link?.href || '';
          const snippet = article.querySelector('div[data-result="snippet"]')?.textContent || '';
          
          if (title && url && !url.includes('duckduckgo.com')) {
            results.push({ title: title.trim(), url: url, snippet: snippet.trim() });
          }
        });
        // Fallback: try older DDG structure
        if (results.length === 0) {
          document.querySelectorAll('.result__a').forEach((link, i) => {
            if (i >= 5) return;
            const item = link.closest('.result');
            const title = link.textContent || '';
            const url = link.href || '';
            const snippet = item?.querySelector('.result__snippet')?.textContent || '';
            
            if (title && url) {
              results.push({ title: title.trim(), url: url, snippet: snippet.trim() });
            }
          });
        }
        return JSON.stringify(results);
      })()
    `);

    clearTimeout(timeout);
    if (searchWin && !searchWin.isDestroyed()) {
      searchWin.destroy();
    }

    console.log('Search Proxy: Extracted results:', results);
    return results; // Return JSON string of results directly
  } catch (error) {
    console.error('Search Proxy Error:', error);
    if (searchWin && !searchWin.isDestroyed()) {
      searchWin.destroy();
    }
    throw error;
  }
});

// Fetch Gemini Models
ipcMain.handle('fetch-gemini-models', async (event, apiKey: string) => {
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`);
    if (!response.ok) throw new Error(`Gemini API Error: ${response.statusText}`);
    const data = await response.json();
    return data.models
      .filter((m: any) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m: any) => m.name.replace('models/', ''));
  } catch (error) {
    console.error('Failed to fetch Gemini models:', error);
    throw error;
  }
});

// Fetch OpenAI Models
ipcMain.handle('fetch-openai-models', async (event, apiKey: string) => {
  try {
    const response = await fetch('https://api.openai.com/v1/models', {
      headers: {
        'Authorization': `Bearer ${apiKey}`
      }
    });
    if (!response.ok) throw new Error(`OpenAI API Error: ${response.statusText}`);
    const data = await response.json();
    return data.data
      .filter((m: any) => m.id.includes('gpt')) // Filter for GPT models
      .map((m: any) => m.id)
      .sort();
  } catch (error) {
    console.error('Failed to fetch OpenAI models:', error);
    throw error;
  }
});

// Fetch Claude Models
ipcMain.handle('fetch-claude-models', async (event, apiKey: string) => {
  try {
    // Anthropic doesn't have a simple public list models endpoint that works with just an API key in the same way
    // But we can try the standard one if it exists, otherwise we might need to return a static list
    // or try to hit their models endpoint if available.
    // As of late 2024, Anthropic added a models endpoint.
    const response = await fetch('https://api.anthropic.com/v1/models', {
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      }
    });

    if (!response.ok) {
      // Fallback to static list if endpoint fails (e.g. strict CORS or auth issues)
      console.warn('Anthropic models endpoint failed, using static list');
      return [
        'claude-3-5-sonnet-20240620',
        'claude-3-opus-20240229',
        'claude-3-sonnet-20240229',
        'claude-3-haiku-20240307'
      ];
    }

    const data = await response.json();
    return data.data.map((m: any) => m.id);
  } catch (error) {
    console.error('Failed to fetch Claude models:', error);
    // Fallback
    return [
      'claude-3-5-sonnet-20240620',
      'claude-3-opus-20240229',
      'claude-3-sonnet-20240229',
      'claude-3-haiku-20240307'
    ];
  }
});

// Email scheduler IPC handlers
ipcMain.on('update-email-schedule', async (event, enabled: boolean, sendTime: string) => {
  if (win) {
    const scheduler = await getEmailScheduler();
    scheduler.updateSchedule(enabled, sendTime, win);
  }
});

ipcMain.handle('send-daily-email', async (event, { articles, emailSettings, appSettings }) => {
  try {
    // Use require instead of dynamic import to avoid TypeScript rootDir issues
    // The emailService will be bundled and available at runtime
    const emailService = require('./emailService');
    await emailService.sendDailyNewsreelEmail(articles, emailSettings, appSettings);
    return { success: true };
  } catch (error) {
    console.error('Failed to send daily email:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

// System theme IPC handler
ipcMain.handle('get-system-theme', () => {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
});



// Listen for system theme changes
nativeTheme.on('updated', () => {
  if (win) {
    const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    win.webContents.send('system-theme-changed', theme);
  }
});



// Track multiple summary windows by article ID
const summaryWindows = new Map<string, BrowserWindow>();
const pendingSummaryData = new Map<string, { summary: string; articleTitle: string; articleId: string; theme: string }>();

// Handle request for summary data (invoke/handle pattern - more reliable)
ipcMain.handle('get-summary-data', async (event, articleId: string) => {
  console.log('Main: Received get-summary-data request for article:', articleId);
  const data = pendingSummaryData.get(articleId);

  if (data) {
    console.log('Main: Returning summary data for article:', articleId);
    // Don't delete yet - window might request again
    return { success: true, data };
  } else {
    console.log('Main: No pending data found for article:', articleId);
    return { success: false, error: 'No data available' };
  }
});

// Legacy listener for backward compatibility
ipcMain.on('summary-window-ready', (event, articleId: string) => {
  console.log('Main: Received ready signal from summary window for article:', articleId);
  const data = pendingSummaryData.get(articleId);
  const window = summaryWindows.get(articleId);

  if (data && window && !window.isDestroyed()) {
    console.log('Main: Sending pending summary data immediately for article:', articleId);
    window.webContents.send('update-summary', data);
  }
});

// Create summary window handler
ipcMain.handle('create-summary-window', async (event, { summary, articleTitle, articleId, theme: passedTheme, settings: passedSettings }) => {
  try {
    // Determine theme: use passed theme, or fallback to storage
    let theme = passedTheme;
    let settings = passedSettings;
    if (!theme || !settings) {
      const configSettings = await readConfigAsync('settings');
      const storedSettings = configSettings || (readData()['rss-reader-settings'] || {});
      theme = theme || storedSettings.theme || 'dark';
      settings = settings || storedSettings;
    }

    // Store the data for when window is ready
    const data = { summary, articleTitle, articleId, theme, settings };
    pendingSummaryData.set(articleId, data);
    console.log('Main: Stored pending summary data for article:', articleId);
    console.log('Main: Settings received ttsProvider:', settings?.ttsProvider);

    // Check if window for this article already exists
    const existingWindow = summaryWindows.get(articleId);
    if (existingWindow && !existingWindow.isDestroyed()) {
      console.log('Main: Summary window for this article already exists, focusing');
      existingWindow.focus();
      existingWindow.webContents.send('update-summary', data);
      return { success: true };
    }

    console.log('Main: Creating new summary window for article:', articleId);
    const mainBounds = win?.getBounds();

    // Calculate position - offset each window slightly
    const windowCount = summaryWindows.size;
    const offset = windowCount * 30;

    const summaryWindow = new BrowserWindow({
      width: 500,
      height: 700,
      x: mainBounds ? mainBounds.x + mainBounds.width + offset : undefined,
      y: mainBounds ? mainBounds.y + offset : undefined,
      title: `AI Summary - ${articleTitle.substring(0, 50)}...`,
      // macOS-specific visual effects
      ...(process.platform === 'darwin' ? {
        vibrancy: 'under-window',
        visualEffectState: 'active',
        titleBarStyle: 'hiddenInset',
      } : {}),
      transparent: false,
      backgroundColor: '#1a1a1a',
      alwaysOnTop: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        nodeIntegration: true,
        contextIsolation: false,
        webSecurity: false,
      },
    });

    // Store the window
    summaryWindows.set(articleId, summaryWindow);

    summaryWindow.on('closed', () => {
      console.log('Main: Summary window closed for article:', articleId);
      summaryWindows.delete(articleId);
      pendingSummaryData.delete(articleId);
    });

    // Load the summary page
    // Load the summary page
    const encodedArticleId = encodeURIComponent(articleId);
    if (VITE_DEV_SERVER_URL) {
      await summaryWindow.loadURL(`${VITE_DEV_SERVER_URL}#/summary/${encodedArticleId}?theme=${theme}`);
    } else {
      const indexPath = app.isPackaged
        ? path.join(process.resourcesPath, 'app.asar', 'dist', 'index.html')
        : path.join(__dirname, '../dist/index.html');
      await summaryWindow.loadFile(indexPath, { hash: `/summary/${encodedArticleId}?theme=${theme}` });
    }


    // Send data immediately after page loads
    summaryWindow.webContents.on('did-finish-load', () => {
      console.log('Main: Summary window finished loading for article:', articleId);
      const currentData = pendingSummaryData.get(articleId);
      if (currentData) {
        console.log('Main: Sending summary data via did-finish-load');
        // Wait a bit for React to mount
        setTimeout(() => {
          if (!summaryWindow.isDestroyed()) {
            summaryWindow.webContents.send('update-summary', currentData);
          }
        }, 100);
      }
    });

    // Also send via dom-ready as a fallback
    summaryWindow.webContents.on('dom-ready', () => {
      console.log('Main: Summary window DOM ready for article:', articleId);
      setTimeout(() => {
        const currentData = pendingSummaryData.get(articleId);
        const currentWindow = summaryWindows.get(articleId);
        if (currentWindow && !currentWindow.isDestroyed() && currentData) {
          console.log('Main: Sending summary data via dom-ready fallback for article:', articleId);
          currentWindow.webContents.send('update-summary', currentData);
        }
      }, 300);
    });

    return { success: true };
  } catch (error) {
    console.error('Failed to create summary window:', error);
    if (articleId) {
      pendingSummaryData.delete(articleId);
    }
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

// Handle regenerate summary request from summary popup window
ipcMain.on('regenerate-summary', () => {
  console.log('Main: Received regenerate-summary signal, forwarding to main window');
  if (win && !win.isDestroyed()) {
    win.webContents.send('trigger-regenerate-summary');
  }
});

ipcMain.handle('test-email-connection', async (event, emailSettings) => {
  console.log('Testing email connection with settings:', {
    host: emailSettings.smtpHost,
    port: emailSettings.smtpPort,
    secure: emailSettings.smtpSecure,
    user: emailSettings.smtpUser
  });

  try {
    const emailService = require('./emailService');
    console.log('Email service loaded:', typeof emailService.testEmailConnection);

    const result = await emailService.testEmailConnection(emailSettings);
    console.log('Test result:', result);
    return { success: result };
  } catch (error) {
    console.error('Failed to test email connection:', error);
    console.error('Error stack:', error instanceof Error ? error.stack : '');
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});


// Helper to fetch via BrowserWindow (bypasses most anti-bot checks)
async function fetchUrlViaWindow(url: string): Promise<{ success: boolean; content?: string; error?: string }> {
  console.log(`Fallback fetching via Window: ${url}`);
  let fetchWin: BrowserWindow | null = new BrowserWindow({
    show: false, // Invisible
    width: 1024,
    height: 768,
    webPreferences: {
      offscreen: true, // Render offscreen
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  try {
    // Set a timeout
    const timeout = setTimeout(() => {
      if (fetchWin && !fetchWin.isDestroyed()) {
        fetchWin.destroy();
        fetchWin = null;
      }
    }, 22000); // 22s timeout

    await fetchWin.loadURL(url, { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36' });

    // Determine wait time based on site - NYT needs more time for images to load
    const isNYT = url.includes('nytimes.com');
    const waitTime = isNYT ? 3000 : 1000;

    // Wait for content to load
    await new Promise(r => setTimeout(r, waitTime));

    if (!fetchWin || fetchWin.isDestroyed()) throw new Error('Window destroyed/timeout');

    // Incrementally scroll to trigger IntersectionObserver lazy loading for NYT or any page with lazy images
    const hasLazyImages = isNYT || await fetchWin.webContents.executeJavaScript(`
      Boolean(document.querySelector('[data-testid="lazyimage-container"], img[data-src], img[data-lazy-src], img[data-original], img[loading="lazy"]'))
    `).catch(() => false);

    if (hasLazyImages) {
      try {
        await fetchWin.webContents.executeJavaScript(`
          (async () => {
            const step = Math.max(500, Math.floor(window.innerHeight * 0.8));
            const maxSteps = 12;
            for (let i = 1; i <= maxSteps; i++) {
              const targetY = Math.min(i * step, document.body.scrollHeight);
              window.scrollTo(0, targetY);
              await new Promise(r => setTimeout(r, 160));
              if (targetY >= document.body.scrollHeight) break;
            }
            window.scrollTo(0, 0);
            await new Promise(r => setTimeout(r, 400));
          })();
        `);
      } catch (e) {
        console.log('Scroll failed:', e);
      }
    }

    if (!fetchWin || fetchWin.isDestroyed()) throw new Error('Window destroyed/timeout');

    // Get HTML - promote lazy-loaded attributes only when current src is empty or a placeholder
    let content = await fetchWin.webContents.executeJavaScript(`
      (function() {
        const isPlaceholder = (src) => {
          if (!src) return true;
          const lower = src.toLowerCase();
          return lower.length < 10 ||
            lower.includes('placeholder') ||
            lower.includes('spacer') ||
            lower.includes('1x1') ||
            lower.includes('pixel') ||
            lower.includes('blank') ||
            lower.includes('loading') ||
            lower.includes('data:image/gif') ||
            lower.includes('data:image/svg');
        };

        const lazyAttrs = ['data-src', 'data-lazy-src', 'data-original', 'data-lazy'];
        document.querySelectorAll('img').forEach(img => {
          const current = img.getAttribute('src') || '';
          if (!isPlaceholder(current)) return;
          for (const attr of lazyAttrs) {
            const val = img.getAttribute(attr);
            if (val && !isPlaceholder(val)) {
              img.setAttribute('src', val);
              break;
            }
          }
        });

        document.querySelectorAll('picture source[srcset]').forEach(source => {
          const img = source.parentElement && source.parentElement.querySelector('img');
          if (img && isPlaceholder(img.getAttribute('src') || '')) {
            const srcset = source.getAttribute('srcset');
            if (srcset) {
              const firstUrl = srcset.trim().split(/\\s+/)[0].replace(/,+$/, '');
              if (firstUrl && !isPlaceholder(firstUrl)) {
                img.setAttribute('src', firstUrl);
              }
            }
          }
        });

        return document.documentElement.outerHTML;
      })();
    `);

    clearTimeout(timeout);
    if (fetchWin && !fetchWin.isDestroyed()) fetchWin.destroy();

    return { success: true, content };
  } catch (error) {
    console.error('Window fetch failed:', error);
    if (fetchWin && !fetchWin.isDestroyed()) fetchWin.destroy();
    return { success: false, error: String(error) };
  }
}

// --------------------------------------------------------------------------
// ETHICS & LEGAL NOTICE
// --------------------------------------------------------------------------
// The following scraping utilities ("Web Source") are designed strictly for
// user-agent based personal content consumption. Outlets that deploy strict
// paywalls should be respected. This code prioritizes publicly available data
// (RSS, AMP caches, Archive snapshots) before attempting direct extraction.
// --------------------------------------------------------------------------

ipcMain.handle('fetch-web-source', async (event, url, settings = {}) => {
  try {
    console.log(`[WebSource] Fetching Web Source: ${url}`);
    let html = '';
    
    // Check if we need to use a browser session or injected cookies
    if (settings.useBrowserSession) {
      console.log(`[WebSource] Using browser session for ${url}`);
      const res = await fetchUrlViaWindow(url);
      if (res.success) {
        html = res.content || '';
      } else {
        throw new Error(res.error || 'Browser session fetch failed');
      }
    } else {
      // Standard Node fetch with custom cookies if provided
      const options: RequestInit = {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.5'
        }
      };
      
      if (settings.cookieSession && options.headers) {
        (options.headers as any)['Cookie'] = settings.cookieSession;
      }
      
      const response = await fetch(url, options);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      html = await response.text();
    }

    const $ = cheerio.load(html);
    const siteTitle = $('title').text() || $('meta[property="og:site_name"]').attr('content') || new URL(url).hostname;
    
    // Extract favicon
    let faviconUrl = '';
    const iconTag = $('link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]').first();
    if (iconTag.length) {
      const href = iconTag.attr('href');
      if (href) {
        faviconUrl = new URL(href, url).href;
      }
    }
    if (!faviconUrl) {
      faviconUrl = `https://www.google.com/s2/favicons?domain=${new URL(url).hostname}&sz=64`;
    }

    // Extraction logic prioritizing semantic elements
    const itemSelectors = ['article', '[class*="post"]', '[class*="article"]', '[class*="story"]', '[class*="entry"]'];
    let itemsFound: any[] = [];
    
    for (const selector of itemSelectors) {
      $(selector).each((_, el) => {
        const item = $(el);
        const titleEl = item.find('h1, h2, h3').first();
        const linkEl = item.find('a').first();
        const summaryEl = item.find('p').first();
        const dateEl = item.find('time[datetime], [class*="date"]').first();
        
        const title = titleEl.text().trim();
        let link = linkEl.attr('href');
        const summary = summaryEl.text().trim();
        
        let pubDateStr = dateEl.attr('datetime') || dateEl.text().trim() || new Date().toISOString();
        let pubDate;
        try {
          pubDate = new Date(pubDateStr).toISOString();
        } catch {
          pubDate = new Date().toISOString();
        }

        if (title && link) {
          try {
            link = new URL(link, url).href; // Resolve relative URL
          } catch {
            // keep original if fails
          }
          
          if (!itemsFound.some(i => i.link === link)) {
            // Generate id using md5
            const id = crypto.createHash('md5').update(link).digest('hex');
            
            itemsFound.push({
              id,
              title,
              link,
              contentSnippet: summary || title,
              pubDate,
              creator: siteTitle,
              categories: [],
              isWebSource: true
            });
          }
        }
      });
      // Break early if we've found a substantial amount of items (limit to 30)
      if (itemsFound.length > 5) {
        break;
      }
    }

    // Extraction fallback if <3 items found (Grep generic <a> tags)
    if (itemsFound.length < 3) {
      console.log(`[WebSource] Only ${itemsFound.length} items found. Trying fallback extraction...`);
      $('a').each((_, el) => {
        const item = $(el);
        const title = item.text().trim();
        let link = item.attr('href');
        
        // Skip links in nav, footer, header
        const parentTypes = item.parents('nav, footer, header, .nav, .footer, .header, aside, .sidebar').length;
        if (parentTypes > 0) return;

        if (title.length > 20 && link) {
          try {
            link = new URL(link, url).href;
          } catch {
            return;
          }

          if (link.startsWith('http') && !itemsFound.some(i => i.link === link)) {
            const id = crypto.createHash('md5').update(link).digest('hex');
            itemsFound.push({
              id,
              title,
              link,
              contentSnippet: title,
              pubDate: new Date().toISOString(),
              creator: siteTitle,
              categories: [],
              isWebSource: true
            });
          }
        }
      });
    }

    return { 
      success: true, 
      data: {
        siteTitle,
        faviconUrl,
        items: itemsFound.slice(0, 30) // Cap at 30 items
      }
    };
  } catch (error) {
    console.error('[WebSource] Scrape failed:', error);
    return { success: false, error: String(error) };
  }
});

const FEED_ACCEPT_HEADER =
  'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, application/feed+json;q=0.7, application/json;q=0.6, */*;q=0.5';
const FEED_USER_AGENT = 'SimonReads/5.0 (+https://github.com/newcolour/SimonReads)';
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const FEED_FALLBACK_STATUSES = new Set([401, 403, 406, 429, 503]);

function isBotChallengeBody(content?: string): boolean {
  if (!content) return false;
  const trimmed = content.trimStart();
  if (
    trimmed.startsWith('<?xml') ||
    trimmed.startsWith('<rss') ||
    trimmed.startsWith('<feed') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[')
  ) {
    return false;
  }
  const head = trimmed.slice(0, 4096);
  return (
    head.includes('cf-challenge') ||
    head.includes('challenge-platform') ||
    head.includes('<title>Just a moment...</title>') ||
    head.includes('<title>Checking your browser...</title>') ||
    (trimmed.length < 10000 && head.includes('security check'))
  );
}

type FetchUrlOptions = {
  etag?: string;
  lastModified?: string;
  skipPaywallCascade?: boolean;
  isFeedRequest?: boolean;
};

async function performNetFetch(
  url: string,
  mode: 'feed-primary' | 'feed-browser-fallback' | 'article',
  options?: FetchUrlOptions
): Promise<any> {
  let cookieHeader = '';
  if (mode !== 'feed-primary') {
    const cookies = await session.defaultSession.cookies.get({ url });
    cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join('; ');
  }

  return new Promise((resolve) => {
    const requestOptions: Electron.ClientRequestConstructorOptions =
      mode === 'feed-primary'
        ? { method: 'GET', url, redirect: 'follow', credentials: 'omit' }
        : { method: 'GET', url, redirect: 'follow', session: session.defaultSession, credentials: 'include' };

    const request = net.request(requestOptions);

    if (mode === 'article') {
      request.setHeader('User-Agent', BROWSER_USER_AGENT);
      request.setHeader(
        'Accept',
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7'
      );
      request.setHeader('Upgrade-Insecure-Requests', '1');
      request.setHeader('Connection', 'keep-alive');
    } else if (mode === 'feed-browser-fallback') {
      request.setHeader('User-Agent', BROWSER_USER_AGENT);
      request.setHeader('Accept', FEED_ACCEPT_HEADER);
      request.setHeader('Connection', 'keep-alive');
    } else {
      request.setHeader('User-Agent', FEED_USER_AGENT);
      request.setHeader('Accept', FEED_ACCEPT_HEADER);
    }

    request.setHeader('Accept-Language', 'en-US,en;q=0.9');
    request.setHeader('Accept-Encoding', 'gzip, deflate, br');

    if (cookieHeader) request.setHeader('Cookie', cookieHeader);
    if (options?.etag) request.setHeader('If-None-Match', options.etag);
    if (options?.lastModified) request.setHeader('If-Modified-Since', options.lastModified);

    let responseData = '';

    request.on('response', (response) => {
      if (response.statusCode === 304) {
        const rawEtag = response.headers['etag'];
        const rawLastMod = response.headers['last-modified'];
        resolve({
          success: true,
          notModified: true,
          status: 304,
          statusCode: 304,
          etag: (Array.isArray(rawEtag) ? rawEtag[0] : rawEtag) || options?.etag,
          lastModified: (Array.isArray(rawLastMod) ? rawLastMod[0] : rawLastMod) || options?.lastModified,
        });
        return;
      }

      if (response.statusCode === 403 || response.statusCode === 503 || response.statusCode === 429) {
        console.log(`Primary fetch blocked (${mode}): ${response.statusCode}`);
        resolve({
          success: false,
          statusCode: response.statusCode,
          error: `Status ${response.statusCode}`,
          attemptFallback: !options?.skipPaywallCascade && !options?.isFeedRequest,
        });
        return;
      }

      if (response.statusCode !== 200) {
        resolve({
          success: false,
          statusCode: response.statusCode,
          error: `Failed to fetch: ${response.statusCode} ${response.statusMessage}`,
        });
        return;
      }

      const rawEtag = response.headers['etag'];
      const rawLastMod = response.headers['last-modified'];
      const etag = Array.isArray(rawEtag) ? rawEtag[0] : rawEtag;
      const lastModified = Array.isArray(rawLastMod) ? rawLastMod[0] : rawLastMod;

      response.on('data', (chunk) => {
        responseData += chunk.toString();
      });

      response.on('end', () => {
        resolve({ success: true, statusCode: 200, content: responseData, etag, lastModified });
      });

      response.on('error', (error: Error) => {
        resolve({ success: false, error: error.message });
      });
    });

    request.on('error', (error: Error) => {
      resolve({ success: false, error: error.message });
    });

    request.end();
  });
}

ipcMain.handle('fetch-url', async (_event, url: string, options?: FetchUrlOptions) => {
  try {
    console.log(`Fetching URL content: ${url}`);

    if (options?.isFeedRequest) {
      const primaryResult = await performNetFetch(url, 'feed-primary', options);
      if (primaryResult.notModified) {
        return primaryResult;
      }

      const needsFallback =
        (!primaryResult.success &&
          primaryResult.statusCode !== undefined &&
          FEED_FALLBACK_STATUSES.has(primaryResult.statusCode)) ||
        (primaryResult.success && isBotChallengeBody(primaryResult.content));

      if (!needsFallback) {
        return primaryResult;
      }

      const fallbackResult = await performNetFetch(url, 'feed-browser-fallback', options);
      if ((fallbackResult.success && !isBotChallengeBody(fallbackResult.content)) || fallbackResult.notModified) {
        return fallbackResult;
      }
      return !primaryResult.success ? primaryResult : fallbackResult;
    }

    const result = await performNetFetch(url, 'article', options);

    if (result.notModified) {
      return result;
    }

    // If primary fetch failed with a blocking status, or if successful but content looks like a captcha/challenge
    if (!options?.skipPaywallCascade && (result.attemptFallback || (result.success && (
      isBotChallengeBody(result.content) ||
      result.content.length < 500 // Too short to be real article
    )))) {
      console.log('Detected blocking or challenge, initiating Paywall Bypass Cascade...');
      
      try {
        // Cascade Step 1: Google AMP
        console.log(`[FetchUrl] Trying Google AMP Cache...`);
        const ampUrl = `https://cdn.ampproject.org/c/s/${url.replace(/^https?:\/\//, '')}`;
        const ampResponse = await fetch(ampUrl, { headers: { 'User-Agent': 'Mozilla/5.0' }});
        if (ampResponse.ok) {
          const html = await ampResponse.text();
          console.log(`[FetchUrl] AMP Cache successful!`);
          return { success: true, content: html, paywallMethodUsed: 'amp' };
        }

        // Cascade Step 2: Archive.org
        console.log(`[FetchUrl] AMP failed. Trying Archive.org Wayback Machine...`);
        const archiveApi = `https://archive.org/wayback/available?url=${encodeURIComponent(url)}`;
        const archiveApiRes = await fetch(archiveApi);
        if (archiveApiRes.ok) {
          const archiveData = await archiveApiRes.json();
          if (archiveData && archiveData.archived_snapshots && archiveData.archived_snapshots.closest && archiveData.archived_snapshots.closest.available) {
            const snapshotUrl = archiveData.archived_snapshots.closest.url;
            const archiveHtmlRes = await fetch(snapshotUrl);
            if (archiveHtmlRes.ok) {
              const html = await archiveHtmlRes.text();
              console.log(`[FetchUrl] Archive.org Cache successful!`);
              return { success: true, content: html, paywallMethodUsed: 'archive' };
            }
          }
        }
      } catch (fallbackError) {
        console.error(`[FetchUrl] Fallback error:`, fallbackError);
      }

      console.log('Trying fallback fetch via Window...');
      const windowRes: any = await fetchUrlViaWindow(url);
      windowRes.paywallMethodUsed = 'browser';
      
      // Cascade Step 3: Partial Content (if Window fetch also fails to get full context)
      if (!windowRes.success || windowRes.content.length < 500) {
         if (result.content && result.content.length > 500) {
            // we have some partial payload from the original net.request that might be viable
            const dom = new JSDOM(result.content, { url });
            const reader = new Readability(dom.window.document);
            const article = reader.parse();
            if (article && article.textContent) {
              return { success: true, content: result.content, paywallMethodUsed: 'partial' };
            }
         }
      }
      return windowRes;
    }

    return result;

  } catch (error) {
    console.error(`Error fetching URL ${url}:`, error);
    if (options?.skipPaywallCascade) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
    // Try fallback on general error too
    return await fetchUrlViaWindow(url);
  }
});

process.env.DIST = path.join(__dirname, '../dist');
process.env.VITE_PUBLIC = app.isPackaged ? process.env.DIST : path.join(process.env.DIST, '../public');

let win: BrowserWindow | null;
// 🚧 Use ['ENV_NAME'] avoid vite:define plugin - Vite@2.x
const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL'];

const AUTH_DOMAINS = [
  'google.com',
  'accounts.google.com',
  'googleapis.com',
  'facebook.com',
  'fb.com',
  'meta.com',
  'apple.com',
  'appleid.apple.com',
  'microsoft.com',
  'microsoftonline.com',
  'live.com',
  'github.com',
  'twitter.com',
  'x.com',
  'linkedin.com',
  'auth0.com',
  'okta.com',
  'clerk.com',
  'clerk.accounts.dev',
  'firebaseapp.com',
  'web.app',
  'piano.io',
  'tinypass.com',
  'zephr.com',
  'pelcro.com',
  'gigya.com',
  'b2clogin.com',
  'cognito',
  'gedi.it',
  'gedidigital.it',
  'repubblica.it',
  'corriere.it',
  'rcs.it',
  'nytimes.com',
  'wsj.com',
  'dowjones.com',
  'theguardian.com',
  'ft.com',
  'economist.com',
  'substack.com',
  'medium.com',
  'bloomberg.com',
  'washingtonpost.com',
  'ilsole24ore.com',
];

const AUTH_KEYWORDS = [
  'login',
  'signin',
  'sign-in',
  'signup',
  'sign-up',
  'auth',
  'oauth',
  'oidc',
  'sso',
  'saml',
  'idp',
  'federat',
  'account',
  'session',
  'verification',
  'challenge',
  'consent',
  'password',
  'credential',
  'authorize',
  'callback',
  'token',
  'subscribe',
  'register',
  'connect',
  'dialog',
];

const STANDARD_FRAME_NAMES = new Set(['', '_blank', '_self', '_top', '_parent']);

function shouldAllowInAppPopup(details: Electron.HandlerDetails, isFromPopup: boolean): boolean {
  if (isFromPopup) {
    return true;
  }

  const lowerUrl = (details.url || '').trim().toLowerCase();
  const features = (details.features || '').toLowerCase();
  const frameName = (details.frameName || '').trim().toLowerCase();

  if (lowerUrl === '' || lowerUrl.startsWith('about:blank')) {
    return true;
  }

  if (
    features.includes('width=') ||
    features.includes('height=') ||
    features.includes('popup') ||
    features.includes('left=') ||
    features.includes('top=') ||
    features.includes('menubar=no') ||
    features.includes('toolbar=no')
  ) {
    return true;
  }

  if (!STANDARD_FRAME_NAMES.has(frameName)) {
    return true;
  }

  if (AUTH_DOMAINS.some(domain => lowerUrl.includes(domain))) {
    return true;
  }

  if (AUTH_KEYWORDS.some(keyword => lowerUrl.includes(keyword))) {
    return true;
  }

  return false;
}

function configurePopupSupport(contents: Electron.WebContents, isFromPopup: boolean) {
  contents.setWindowOpenHandler((details) => {
    const url = details.url || '';
    console.log(`[Popup:${isFromPopup ? 'child' : 'webview'}] Window open request:`, {
      url,
      frameName: details.frameName,
      features: details.features,
    });

    if (shouldAllowInAppPopup(details, isFromPopup)) {
      console.log(`[Popup:${isFromPopup ? 'child' : 'webview'}] Allowing in-app popup:`, url || '(blank)');
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 600,
          height: 700,
          autoHideMenuBar: true,
          skipTaskbar: false,
          alwaysOnTop: false,
          center: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          },
        },
      };
    }

    if (url.startsWith('http:') || url.startsWith('https:')) {
      console.log(`[Popup:${isFromPopup ? 'child' : 'webview'}] Denying popup, opening external:`, url);
      require('electron').shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  contents.on('did-create-window', (childWindow) => {
    childWindow.setMenuBarVisibility(false);
    configurePopupSupport(childWindow.webContents, true);
  });
}

function createWindow() {
  // Create a minimal menu (this is required for basic keyboard shortcuts on macOS)
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{
      label: app.getName(),
      submenu: [
        { role: 'about' as const },
        { type: 'separator' as const },
        { role: 'hide' as const },
        { role: 'hideOthers' as const },
        { role: 'unhide' as const },
        { type: 'separator' as const },
        { role: 'quit' as const }
      ]
    }] : []),
    {
      label: 'File',
      submenu: [
        { role: 'close' as const },
        ...(process.platform !== 'darwin' ? [{ role: 'quit' as const }] : []) // Quit is in App menu on Mac
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const },
        { role: 'redo' as const },
        { type: 'separator' as const },
        { role: 'cut' as const },
        { role: 'copy' as const },
        { role: 'paste' as const },
        { role: 'selectAll' as const }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' as const },
        { role: 'forceReload' as const },
        { role: 'toggleDevTools' as const },
        { type: 'separator' as const },
        { role: 'resetZoom' as const },
        { role: 'zoomIn' as const },
        { role: 'zoomOut' as const },
        { type: 'separator' as const },
        { role: 'togglefullscreen' as const }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' as const },
        { role: 'close' as const },
        ...(process.platform === 'darwin' ? [
          { type: 'separator' as const },
          { role: 'front' as const }
        ] : [])
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);

  win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'SimonReads',
    show: false, // Start hidden - show when ready
    // macOS-specific visual effects
    ...(process.platform === 'darwin' ? {
      vibrancy: 'under-window',
      visualEffectState: 'active',
      titleBarStyle: 'hiddenInset',
    } : {}),
    transparent: false,
    backgroundColor: '#1a1a1a',
    autoHideMenuBar: true, // Hide menu bar on Windows/Linux (press Alt to show)
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: true,
      contextIsolation: false,
      webSecurity: false, // Allow fetching RSS feeds from other domains
      webviewTag: true, // Enable <webview> tag
    },
  });

  // Show window when ready to prevent white flash
  win.once('ready-to-show', () => {
    console.log('Window ready to show');
    win?.show();
    win?.focus();
  });

  // Fallback: show after max 3 seconds even if not fully ready
  setTimeout(() => {
    if (win && !win.isVisible()) {
      console.log('Window show timeout - forcing visibility');
      win.show();
    }
  }, 3000);

  // Set a modern user agent for the session
  const userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
  win.webContents.session.setUserAgent(userAgent);

  // Strip X-Frame-Options and CSP headers to allow embedding sites like omgubuntu
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...details.responseHeaders };

    // Remove blocking headers
    const headersToRemove = [
      'x-frame-options',
      'content-security-policy',
      'frame-options'
    ];

    Object.keys(responseHeaders).forEach(header => {
      if (headersToRemove.includes(header.toLowerCase())) {
        delete responseHeaders[header];
      }
    });

    callback({
      cancel: false,
      responseHeaders,
    });
  });

  // Ad blocker - block requests to known ad/tracking domains (keeping social login SDKs unblocked)
  const adDomains = [
    'doubleclick.net',
    'googlesyndication.com',
    'googleadservices.com',
    'google-analytics.com',
    'googletagmanager.com',
    'facebook.com/tr',
    'connect.facebook.net/signals/',
    'fbevents.js',
    'scorecardresearch.com',
    'outbrain.com',
    'taboola.com',
    'advertising.com',
    'adnxs.com',
    'adsystem.com',
    'adservice.google',
    'criteo.com',
    'quantserve.com',
    'pubmatic.com',
    'rubiconproject.com',
    'amazon-adsystem.com',
    'adsafeprotected.com',
    'moatads.com',
    'chartbeat.com',
    'newrelic.com',
    'hotjar.com',
    'mouseflow.com',
    'clicktale.com',
    'crazyegg.com',
    'zedo.com',
    'adroll.com',
    'serving-sys.com',
    'turn.com',
    'casalemedia.com',
    'bluekai.com',
    'exelator.com',
    'addthis.com',
    'sharethis.com',
  ];

  win.webContents.session.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
    const url = details.url.toLowerCase();
    const shouldBlock = adDomains.some(domain => url.includes(domain));

    callback({ cancel: shouldBlock });
  });

  // Handle popups from the main window
  win.webContents.setWindowOpenHandler((details) => {
    const url = details.url || '';
    console.log('Window open request:', url);

    if (shouldAllowInAppPopup(details, false)) {
      console.log('Allowing auth popup in-app:', url || '(blank)');
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 600,
          height: 700,
          autoHideMenuBar: true,
          skipTaskbar: false,
          alwaysOnTop: false,
          center: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          }
        }
      };
    }

    // If the URL starts with http/https, open in default browser
    if (url.startsWith('http:') || url.startsWith('https:')) {
      require('electron').shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  win.webContents.on('did-create-window', (childWindow) => {
    childWindow.setMenuBarVisibility(false);
    configurePopupSupport(childWindow.webContents, true);
  });

  // Configure popup support for every attached <webview> (and its nested popup windows)
  win.webContents.on('did-attach-webview', (_event, webviewContents) => {
    configurePopupSupport(webviewContents, false);
  });

  // Test active push message to Renderer-process.
  win.webContents.on('did-finish-load', () => {
    win?.webContents.send('main-process-message', (new Date).toLocaleString());
  });

  if (VITE_DEV_SERVER_URL) {
    // Development mode
    win.loadURL(VITE_DEV_SERVER_URL);
    win.webContents.openDevTools(); // Open DevTools for debugging
  } else {
    // Production mode – load the bundled index.html correctly
    const indexPath = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar', 'dist', 'index.html')
      : path.join(__dirname, '../../dist/index.html');
    win.loadFile(indexPath).catch(err => {
      console.error('Failed to load index.html:', err);
    });
    // Open DevTools for debugging
    // win.webContents.openDevTools();
  }

  // Setup email scheduler (deferred for faster startup)
  if (win) {
    win.once('ready-to-show', async () => {
      const scheduler = await getEmailScheduler();
      scheduler.setupEmailScheduler(win!);
    });
  }

}

app.on('window-all-closed', async () => {
  const scheduler = await getEmailScheduler();
  scheduler.stopScheduler(); // Stop email scheduler
  if (process.platform !== 'darwin') {
    app.quit();
    win = null;
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

app.on('before-quit', async () => {
  const scheduler = await getEmailScheduler();
  scheduler.stopScheduler(); // Ensure scheduler is stopped
});

app.whenReady().then(createWindow);
