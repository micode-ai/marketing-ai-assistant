import { ChatOpenAI } from '@langchain/openai';

const DEFAULT_MODEL = 'gpt-6-sol';

/** OpenAI switches these off on 2027-01-14; an OPENAI_MODEL set earlier may still name one. */
const RETIRED_MODELS = /^gpt-(4o|4o-mini|4\.1|4\.1-mini)(-\d{4}-\d{2}-\d{2})?$/;

export function resolveModel(configured?: string): string {
  return !configured || RETIRED_MODELS.test(configured) ? DEFAULT_MODEL : configured;
}

export const MODEL = resolveModel(process.env['OPENAI_MODEL']);

/**
 * The only place that builds a chat model. GPT-6 in Chat Completions rejects `max_tokens`, and rejects
 * `temperature` unless reasoning is off; this LangChain version knows neither parameter, so they go
 * through `modelKwargs`.
 */
export function createChatModel(temperature: number, maxTokens?: number, model = MODEL): ChatOpenAI {
  const apiKey = process.env['OPENAI_API_KEY'];
  if (!model.startsWith('gpt-6')) return new ChatOpenAI({ model, temperature, maxTokens, apiKey });
  return new ChatOpenAI({
    model,
    temperature,
    apiKey,
    modelKwargs: { reasoning_effort: 'none', ...(maxTokens ? { max_completion_tokens: maxTokens } : {}) },
  });
}
