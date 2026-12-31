import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';

interface LanguageRequestItem {
  key: string;
  name: string;
}

interface TranslateRequestBody {
  phrase?: unknown;
  languages?: unknown;
}

interface TranslationItem {
  key: string;
  native: string;
  romanized: string;
}

interface TranslationPayload {
  translations: TranslationItem[];
}

const MAX_PHRASE_LENGTH = 80;
const MAX_LANGUAGES = 80;
const VALID_LANG_KEY = /^[a-z_]{2,12}$/i;

const app = express();
app.use(express.json({ limit: '100kb' }));

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractApiError(err: unknown): { status: number; message: string } {
  const record = (err && typeof err === 'object' ? err : {}) as {
    status?: number;
    statusCode?: number;
    message?: string;
    error?: { code?: number; message?: string };
  };
  const status =
    Number(record.status || record.statusCode || record.error?.code) || 500;
  const rawMessage =
    (typeof record.error?.message === 'string' && record.error.message) ||
    (typeof record.message === 'string' && record.message) ||
    'Translation failed.';

  if (status === 400 || status === 403) {
    if (/api key|permission|unauthenticated|forbidden|credential/i.test(rawMessage)) {
      return {
        status,
        message:
          'Translation key error. Check GEMINI_API_KEY in Settings > Secrets and try again.',
      };
    }
  }
  if (status === 429) {
    return {
      status: 429,
      message: 'Translation rate limit reached. Please wait a moment and try again.',
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: rawMessage.slice(0, 200),
  };
}

app.post('/api/translate', async (req: Request, res: Response) => {
  const body = (req.body || {}) as TranslateRequestBody;

  const phrase = typeof body.phrase === 'string' ? body.phrase.trim() : '';
  if (!phrase) {
    res.status(400).json({ error: 'Please enter a word or phrase to translate.' });
    return;
  }
  if (phrase.length > MAX_PHRASE_LENGTH) {
    res.status(400).json({
      error: `Please keep the phrase under ${MAX_PHRASE_LENGTH} characters.`,
    });
    return;
  }

  if (!Array.isArray(body.languages) || body.languages.length === 0) {
    res.status(400).json({ error: 'Missing target languages list.' });
    return;
  }
  if (body.languages.length > MAX_LANGUAGES) {
    res.status(400).json({ error: 'Too many target languages requested.' });
    return;
  }

  const languages: LanguageRequestItem[] = [];
  const seenKeys = new Set<string>();
  for (const item of body.languages) {
    if (!item || typeof item !== 'object') continue;
    const rawKey = (item as { key?: unknown }).key;
    const rawName = (item as { name?: unknown }).name;
    if (typeof rawKey !== 'string' || typeof rawName !== 'string') continue;
    const key = rawKey.trim();
    const name = rawName.trim().slice(0, 60);
    if (!VALID_LANG_KEY.test(key) || !name || seenKeys.has(key)) continue;
    seenKeys.add(key);
    languages.push({ key, name });
  }

  if (languages.length === 0) {
    res.status(400).json({ error: 'No valid target languages provided.' });
    return;
  }

  const ai = createGeminiClient();
  if (!ai) {
    res.status(500).json({
      error:
        'GEMINI_API_KEY is not configured. Add it in Settings > Secrets and try again.',
    });
    return;
  }

  const languageLines = languages.map((l) => `- ${l.key}: ${l.name}`).join('\n');

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      store: false,
      generation_config: {
        thinking_level: 'low',
      },
      system_instruction:
        'You are a world-class multilingual localization expert for an interactive world map. Translate the user phrase into natural, concise, culturally authentic expressions suitable for rendering inside country borders and floating map callouts. For each language, provide both "native" (using the language\'s standard writing script) and "romanized" (clean, natural Latin-alphabet transliteration; identical to "native" when the language already uses Latin script). Preserve punctuation and numbers where appropriate. Return every requested language key exactly once in the JSON translations array.',
      input: `Translate this phrase into every language listed below:\n"${phrase}"\n\nTarget languages (key: Language Name):\n${languageLines}`,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            translations: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  key: { type: 'string' },
                  native: { type: 'string' },
                  romanized: { type: 'string' },
                },
                required: ['key', 'native', 'romanized'],
              },
            },
          },
          required: ['translations'],
        },
      },
    });

    const rawText = interaction.output_text;
    if (!rawText) {
      res.status(502).json({ error: 'Translation service returned an empty response.' });
      return;
    }

    const parsed = JSON.parse(rawText) as Partial<TranslationPayload>;
    if (!Array.isArray(parsed.translations)) {
      res.status(502).json({ error: 'Translation service returned an invalid format.' });
      return;
    }

    const translations: Record<string, { native: string; romanized: string }> = {};
    for (const entry of parsed.translations) {
      if (!entry || typeof entry !== 'object') continue;
      const key = typeof entry.key === 'string' ? entry.key.trim() : '';
      const native = typeof entry.native === 'string' ? entry.native.trim() : '';
      const romanized =
        typeof entry.romanized === 'string' ? entry.romanized.trim() : '';
      if (!seenKeys.has(key) || !native) continue;
      translations[key] = {
        native: native.slice(0, 120),
        romanized: (romanized || native).slice(0, 120),
      };
    }

    const count = Object.keys(translations).length;
    if (count === 0) {
      res.status(502).json({ error: 'No translations could be generated. Please try again.' });
      return;
    }

    res.json({
      phrase,
      count,
      translations,
    });
  } catch (err) {
    console.error('[/api/translate] error:', err);
    const { status, message } = extractApiError(err);
    res.status(status).json({ error: message });
  }
});

function resolveSiteOrigin(req: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      // Fall through to request headers
    }
  }
  const protoHeader = req.get('x-forwarded-proto');
  const protoRaw = protoHeader ? protoHeader.split(',')[0].trim() : req.protocol;
  const proto = protoRaw === 'https' ? 'https' : 'http';
  const hostRaw = (req.get('x-forwarded-host') || req.get('host') || 'localhost:3000').trim();
  try {
    return new URL(`${proto}://${hostRaw}`).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, (ch) => {
    switch (ch) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case '"': return '&quot;';
      default: return '&apos;';
    }
  });
}

function injectAbsoluteSeoUrls(html: string, origin: string): string {
  const safeOrigin = escapeXml(origin);
  const ogImagePath = '/og-image.jpg';
  return html
    .replace('<!-- seo-canonical -->', `<link rel="canonical" href="${safeOrigin}/" />`)
    .replace('<meta property="og:url" content="" />', `<meta property="og:url" content="${safeOrigin}/" />`)
    .replace(
      `<meta property="og:image" content="${ogImagePath}" />`,
      `<meta property="og:image" content="${safeOrigin}${ogImagePath}" />`,
    )
    .replace(
      `<meta name="twitter:image" content="${ogImagePath}" />`,
      `<meta name="twitter:image" content="${safeOrigin}${ogImagePath}" />`,
    );
}

app.get('/robots.txt', (req: Request, res: Response) => {
  const origin = resolveSiteOrigin(req);
  res
    .type('text/plain')
    .send(`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`);
});

app.get('/sitemap.xml', (req: Request, res: Response) => {
  const origin = escapeXml(resolveSiteOrigin(req));
  const lastmod = new Date().toISOString().slice(0, 10);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${origin}/</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>
`;
  res.type('application/xml').send(xml);
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexPath = path.join(distDir, 'index.html');
    const indexHtml = fs.existsSync(indexPath)
      ? fs.readFileSync(indexPath, 'utf-8')
      : null;

    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir, { index: false }));
      app.get('*', (req, res) => {
        if (indexHtml) {
          const origin = resolveSiteOrigin(req);
          res.type('html').send(injectAbsoluteSeoUrls(indexHtml, origin));
          return;
        }
        res.sendFile(indexPath);
      });
    }
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`WorldWord Globe server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
