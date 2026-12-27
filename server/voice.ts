import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { generateText } from 'ai';
import { AppError } from './commerce.ts';

export async function transcribeAudio(audio: Buffer, mediaType: string): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new AppError('VOICE_UNAVAILABLE', 'Set GEMINI_API_KEY in .env and restart the server to use voice input.', 503);
  try {
    const google = createGoogleGenerativeAI({ apiKey });
    const result = await generateText({
      model: google(process.env.GEMINI_VOICE_MODEL?.trim() || process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite'),
      maxOutputTokens: 200,
      messages: [{ role: 'user', content: [
        { type: 'text', text: 'Transcribe the speech in this short recording verbatim. Preserve the original language, including Hindi or Hinglish. Return only the spoken words, without commentary, quotation marks, or formatting. If there is no intelligible speech, return an empty response.' },
        { type: 'file', mediaType, data: audio }
      ] }]
    });
    return result.text.trim().replace(/^['"“]|['"”]$/g, '');
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 401 || status === 403) throw new AppError('VOICE_AUTH_FAILED', 'Gemini rejected the API key. Check GEMINI_API_KEY in .env.', 502);
    if (status === 404) throw new AppError('VOICE_MODEL_UNAVAILABLE', 'The Gemini voice model is unavailable. Set GEMINI_VOICE_MODEL to an audio-capable model.', 502);
    if (status === 429) throw new AppError('VOICE_RATE_LIMITED', 'Gemini is rate limited. Try again shortly.', 503);
    throw new AppError('VOICE_TRANSCRIPTION_FAILED', 'Could not transcribe the recording. Check your Gemini model and connection, then try again.', 502);
  }
}
