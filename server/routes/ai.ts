import { Router, type Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { requireAuth } from '../middleware/auth.ts';

export const aiRouter = Router();

const AI_MODEL = 'gemini-helium';
const MAX_PROMPT_LENGTH = 4000;
const REQUEST_TIMEOUT_MS = 30_000;

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!apiKey) {
    return null;
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
        timeout: REQUEST_TIMEOUT_MS,
      },
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

function getUpstreamErrorInfo(error: unknown): { status: number; message: string } {
  const err = error as { status?: number; name?: string; message?: string } | null;
  const rawMessage = typeof err?.message === 'string' ? err.message : '';
  const statusCode = typeof err?.status === 'number' ? err.status : 0;

  if (err?.name === 'AbortError' || /timeout|timed out/i.test(rawMessage)) {
    return {
      status: 504,
      message: 'The AI service timed out. Please try again.',
    };
  }
  if (statusCode === 429 || /\b429\b|RESOURCE_EXHAUSTED|quota/i.test(rawMessage)) {
    return {
      status: 429,
      message: 'AI rate limit reached. Please wait a moment and try again.',
    };
  }
  if (statusCode === 503 || /\b503\b|high demand|UNAVAILABLE/i.test(rawMessage)) {
    return {
      status: 503,
      message: 'The AI model is temporarily busy. Please try again shortly.',
    };
  }
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMessage)
  ) {
    return {
      status: 502,
      message: 'AI service authentication failed. Please check the server API key configuration.',
    };
  }
  return {
    status: 500,
    message: 'Failed to generate AI response. Please try again.',
  };
}

function writeSseEvent(res: Response, payload: Record<string, unknown>): void {
  if (!res.writableEnded && !res.destroyed) {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  }
}

aiRouter.post('/chat', requireAuth, async (req, res) => {
  const body = req.body as { prompt?: unknown; stream?: unknown } | undefined;
  const rawPrompt = body?.prompt;
  const useStream = body?.stream === true;

  if (typeof rawPrompt !== 'string' || !rawPrompt.trim()) {
    res.status(400).json({ error: 'Prompt is required.' });
    return;
  }

  const prompt = rawPrompt.trim();
  if (prompt.length > MAX_PROMPT_LENGTH) {
    res.status(400).json({ error: `Prompt must not exceed ${MAX_PROMPT_LENGTH} characters.` });
    return;
  }

  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({ error: 'AI service is not configured.' });
    return;
  }

  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  });

  const systemInstruction =
    'You are SchoolHub AI, an intelligent assistant for the SchoolHub (EduPage) school management system. You help teachers, administrators, students, and parents with timetables, lesson planning, student attendance tracking, class management, and school operations for academic year 2026/2027. Be concise, helpful, professional, and reply in the same language as the user query (Arabic or English).';

  try {
    if (useStream) {
      const stream = await ai.interactions.create({
        model: AI_MODEL,
        input: prompt,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'low' },
        stream: true,
        store: false,
      });

      if (clientClosed || res.destroyed) {
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();

      for await (const event of stream) {
        if (clientClosed || res.destroyed) {
          break;
        }
        if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
          writeSseEvent(res, { text: event.delta.text });
        }
      }

      if (!res.writableEnded && !res.destroyed) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
      return;
    }

    const interaction = await ai.interactions.create({
      model: AI_MODEL,
      input: prompt,
      system_instruction: systemInstruction,
      generation_config: { thinking_level: 'low' },
      store: false,
    });

    if (clientClosed || res.destroyed) {
      return;
    }

    res.json({ reply: interaction.output_text || 'No response generated.' });
  } catch (error: unknown) {
    console.error('[AI Chat Error]', error);
    if (clientClosed || res.destroyed) {
      return;
    }
    const { status, message } = getUpstreamErrorInfo(error);
    if (!res.headersSent) {
      res.status(status).json({ error: message });
    } else if (!res.writableEnded) {
      writeSseEvent(res, { error: message });
      res.end();
    }
  }
});
