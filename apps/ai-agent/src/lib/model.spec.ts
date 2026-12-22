import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const mockChatOpenAI = jest.fn();
jest.mock('@langchain/openai', () => ({
  ChatOpenAI: jest.fn().mockImplementation((args: unknown) => { mockChatOpenAI(args); return {}; }),
}));

import { createChatModel, resolveModel } from './model';

beforeEach(() => mockChatOpenAI.mockReset());

it.each([undefined, '', 'gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4o-2024-08-06'])('replaces %s, switched off on 2027-01-14', (m) => {
  expect(resolveModel(m)).toBe('gpt-6-sol');
});

it('keeps any other configured model', () => expect(resolveModel('gpt-6-luna')).toBe('gpt-6-luna'));

it('GPT-6 gets max_completion_tokens with reasoning off, never max_tokens', () => {
  createChatModel(0.4, 1200, 'gpt-6-sol');
  const args = mockChatOpenAI.mock.calls[0][0];
  expect(args.maxTokens).toBeUndefined();
  expect(args.modelKwargs).toEqual({ reasoning_effort: 'none', max_completion_tokens: 1200 });
});

it('sends no token limit when none is asked for', () => {
  createChatModel(0.7, undefined, 'gpt-6-sol');
  expect(mockChatOpenAI.mock.calls[0][0].modelKwargs).toEqual({ reasoning_effort: 'none' });
});

it('no other file builds a chat model itself', () => {
  const src = join(__dirname, '..');
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));
  expect(files.length).toBeGreaterThan(20);
  const offenders = files.filter((f) => /new ChatOpenAI\(/.test(readFileSync(join(src, f), 'utf8')));
  expect(offenders.map((f) => f.replace(/\\/g, '/'))).toEqual(['lib/model.ts']);
});
