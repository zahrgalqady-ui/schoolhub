import { Router } from 'express';
import { GoogleGenAI } from '@google/genai';

export const aiRouter = Router();

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

aiRouter.post('/chat', async (req, res) => {
  try {
    const { prompt } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      res.status(400).json({ error: 'Prompt is required' });
      return;
    }

    const systemInstruction = `You are SchoolHub AI, an intelligent assistant for the SchoolHub (EduPage) school management system. You help teachers, administrators, students, and parents with timetables, lesson planning, student attendance tracking, class management, and school operations for academic year 2026/2027. Be concise, helpful, professional, and reply in the same language as the user query (Arabic or English).`;

    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input: prompt,
      system_instruction: systemInstruction,
      store: false,
    });

    res.json({ reply: interaction.output_text || 'No response generated.' });
  } catch (error: any) {
    console.error('[AI Chat Error]', error);
    res.status(500).json({ error: error?.message || 'Failed to generate AI response' });
  }
});
