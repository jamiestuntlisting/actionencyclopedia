// The plain words under each still of a breakdown, written by Claude from the stills alone: about three words
// for what happens, so that read in order they tell the scene.
import Anthropic from '@anthropic-ai/sdk';

export interface Still { t: number; thumb: string; text?: string }

const MODEL = 'claude-opus-5-5';
/** Stills sent in one request. The ones before them go along as words, so the story carries on. */
const BATCH = 40;

const SYSTEM = `You are given stills from one action scene of a film, in order. Each still marks a new shot, or a clear change within a shot. For each still, write what happens there in about three plain words, as a sentence fragment in the present tense: who or what, then what they do. "Man rides motorcycle". "Riders chase man". "Bike hits wall". "Woman draws sword".

Read one after another, the lines should tell the scene the way you would tell it to a child: only what happens. Leave out how it was filmed (no "close-up", "wide shot", "camera"), leave out feelings and guesses, and do not name the actors. Call people by what can be seen ("bald man", "rider", "woman in red"), and keep calling the same person the same thing. Use a character's name only when the scene's title gives it. Two to five words each, a capital on the first word, no full stop. When a still is black or shows nothing, say that ("Screen goes dark").

Answer with one line for every still, in the same order.`;

const stamp = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const tidy = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().replace(/[.。]+$/, '').slice(0, 80) : '');

export class WordsError extends Error {
  constructor(message: string, readonly status: 502 | 503 | 429) { super(message); }
}

/**
 * Writes the words for every still that has none (or for all of them when `again`). Returns how many were written.
 * The stills are changed in place.
 */
export async function writeWords(apiKey: string, scene: string, stills: Still[], again = false): Promise<number> {
  const client = new Anthropic({ apiKey });
  let written = 0;
  for (let from = 0; from < stills.length; from += BATCH) {
    const batch = stills.slice(from, from + BATCH);
    if (!again && batch.every((s) => s.text)) continue;
    const before = stills.slice(0, from).map((s) => s.text).filter(Boolean);
    const content: Anthropic.Beta.BetaContentBlockParam[] = [
      { type: 'text', text: `The scene: ${scene}.${before.length ? `\n\nThe scene so far, from the stills before these:\n${before.join('. ')}.` : ''}\n\nHere are ${batch.length} stills.` },
    ];
    batch.forEach((s, i) => {
      content.push({ type: 'text', text: `Still ${i + 1}, at ${stamp(s.t)}:` });
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: s.thumb.slice(s.thumb.indexOf(',') + 1) } });
    });
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        // If the model declines a scene, the request is tried again on another model in the same call.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM,
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: { type: 'object', properties: { lines: { type: 'array', items: { type: 'string' } } }, required: ['lines'], additionalProperties: false } },
        },
        messages: [{ role: 'user', content }],
      });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new WordsError('The key for writing the words was refused. Check ANTHROPIC_API_KEY.', 503);
      if (e instanceof Anthropic.RateLimitError) throw new WordsError('Too many requests just now. Try again in a minute.', 429);
      if (e instanceof Anthropic.APIError) throw new WordsError(`The words could not be written (${e.status ?? 'no answer'}).`, 502);
      throw e;
    }
    if (response.stop_reason === 'refusal') throw new WordsError('The words could not be written for this scene.', 502);
    const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    let lines: unknown;
    try { lines = (JSON.parse(text) as { lines?: unknown }).lines; } catch { lines = null; }
    if (!Array.isArray(lines) || lines.length !== batch.length) throw new WordsError('The words came back in a shape that could not be used. Try again.', 502);
    batch.forEach((s, i) => {
      const line = tidy(lines[i]);
      if (line && (again || !s.text)) { s.text = line; written++; }
    });
  }
  return written;
}
