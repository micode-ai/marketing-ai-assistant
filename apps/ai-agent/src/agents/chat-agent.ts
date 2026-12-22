import { StateGraph, Annotation, END, START } from '@langchain/langgraph';
import { MODEL, createChatModel } from '../lib/model';
import {
  HumanMessage,
  SystemMessage,
  AIMessage,
  ToolMessage,
  BaseMessage,
} from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { prisma } from '../prisma';
import { extractUsage } from '../lib/costs';

function getModel() {
  return createChatModel(0.7);
}

// ── Link mapping ────────────────────────────────────────────

const AGENT_TYPE_LINKS: Record<string, string> = {
  CONTENT: 'content',
  CHECKLIST: 'checklists',
  DOCUMENT: 'documents',
  STRATEGY: 'documents',
  SEO: 'seo',
  EMAIL: 'campaigns',
  ANALYTICS: 'analytics',
};

// ── Tool definition ─────────────────────────────────────────

const runAgentTool = tool(
  async (input, config) => {
    const { projectId, userId } = config?.configurable || {};

    if (!projectId) {
      return 'Error: No project selected. Please ask the user to select a project first before running agents.';
    }

    const apiUrl = process.env['API_URL'] || 'http://localhost:3000';
    const secret = process.env['AGENT_SECRET'];

    try {
      const response = await fetch(`${apiUrl}/api/agent/run-internal`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-agent-secret': secret || '',
        },
        body: JSON.stringify({
          userId,
          projectId,
          agentType: input.agentType,
          input: {
            topic: input.topic,
            type: input.type,
            platform: input.platform,
            description: input.description,
            language: input.language,
          },
        }),
      });

      if (!response.ok) {
        const err = await response.text();
        return `Error dispatching agent: ${err}`;
      }

      const run = (await response.json()) as { id: string };
      const section = AGENT_TYPE_LINKS[input.agentType] || 'overview';
      const webUrl = process.env['WEB_URL'] || 'http://localhost:5173';

      return `Agent run created successfully (ID: ${run.id}). The ${input.agentType} agent is now working. Direct link to results: ${webUrl}/projects/${projectId}/${section}`;
    } catch (e) {
      return `Error calling API: ${String(e)}`;
    }
  },
  {
    name: 'run_agent',
    description:
      'Run a specialized marketing agent to create content, checklists, documents, strategies, SEO analysis, email campaigns, or analytics reports for the user\'s project. Use this when the user asks you to CREATE, GENERATE, or BUILD something — not for answering questions or giving advice.',
    schema: z.object({
      agentType: z
        .enum(['CONTENT', 'CHECKLIST', 'DOCUMENT', 'STRATEGY', 'SEO', 'EMAIL', 'ANALYTICS'])
        .describe('Type of agent to run'),
      topic: z.string().optional().describe('Main topic or subject for the agent task'),
      type: z
        .string()
        .optional()
        .describe(
          'Subtype, e.g. SOCIAL_POST, BLOG_ARTICLE, LAUNCH, WEEKLY, GO_TO_MARKET, etc.',
        ),
      platform: z
        .string()
        .optional()
        .describe('Target platform, e.g. LINKEDIN, TWITTER, INSTAGRAM'),
      description: z
        .string()
        .optional()
        .describe('Detailed description or instructions for what to create'),
      language: z
        .string()
        .optional()
        .describe('Language for the output (e.g. "ru", "pl", "en"). Detect from user message language.'),
    }),
  },
);

// ── Graph state ─────────────────────────────────────────────

const ChatState = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  totalInputTokens: Annotation<number>({
    reducer: (a, b) => a + b,
    default: () => 0,
  }),
  totalOutputTokens: Annotation<number>({
    reducer: (a, b) => a + b,
    default: () => 0,
  }),
  totalCost: Annotation<number>({
    reducer: (a, b) => a + b,
    default: () => 0,
  }),
});

// ── Graph nodes ─────────────────────────────────────────────

async function chatNode(
  state: typeof ChatState.State,
  config?: { configurable?: Record<string, unknown> },
) {
  console.log('[chat-agent] chatNode: invoking model with', state.messages.length, 'messages');
  const model = getModel().bindTools([runAgentTool]);
  const response = await model.invoke(state.messages, config);
  const { inputTokens, outputTokens, cost } = extractUsage(response, MODEL);
  console.log('[chat-agent] chatNode: got response, tool_calls:', (response as any).tool_calls?.length || 0);

  return {
    messages: [response],
    totalInputTokens: inputTokens,
    totalOutputTokens: outputTokens,
    totalCost: cost,
  };
}

async function toolNode(
  state: typeof ChatState.State,
  config?: { configurable?: Record<string, unknown> },
) {
  const lastMessage = state.messages[state.messages.length - 1] as AIMessage;
  const toolCalls = lastMessage.tool_calls || [];
  const results: ToolMessage[] = [];
  console.log('[chat-agent] toolNode: executing', toolCalls.length, 'tool calls');

  for (const tc of toolCalls) {
    console.log('[chat-agent] toolNode: calling', tc.name, 'with args:', JSON.stringify(tc.args));
    const result = await runAgentTool.invoke(tc.args as typeof runAgentTool.schema._type, config);
    console.log('[chat-agent] toolNode: result:', result);
    results.push(
      new ToolMessage({
        content: typeof result === 'string' ? result : JSON.stringify(result),
        tool_call_id: tc.id!,
      }),
    );
  }

  return { messages: results };
}

function shouldUseTool(state: typeof ChatState.State): 'tool' | 'end' {
  const lastMessage = state.messages[state.messages.length - 1] as AIMessage;
  if (lastMessage.tool_calls && lastMessage.tool_calls.length > 0) {
    return 'tool';
  }
  return 'end';
}

// ── Build graph ─────────────────────────────────────────────

const graph = new StateGraph(ChatState)
  .addNode('chat', chatNode)
  .addNode('tool', toolNode)
  .addEdge(START, 'chat')
  .addConditionalEdges('chat', shouldUseTool, {
    tool: 'tool',
    end: END,
  })
  .addEdge('tool', 'chat')
  .compile();

// ── Public interface ────────────────────────────────────────

interface ChatInput {
  message: string;
  projectId?: string;
  history?: Array<{ role: string; content: string }>;
  userId?: string;
}

export async function chatWithAssistant({
  message,
  projectId,
  history = [],
  userId,
}: ChatInput) {
  console.log('[chat-agent] chatWithAssistant called:', { projectId, userId, messageLength: message.length, historyLength: history.length });
  let projectContext = '';

  if (projectId) {
    try {
      const project = await prisma.project.findUnique({
        where: { id: projectId },
        include: {
          _count: { select: { campaigns: true, content: true, checklists: true } },
        },
      });

      if (project) {
        projectContext = `
Current Project Context:
- Project ID: ${project.id}
- Name: ${project.name}
- Description: ${project.description || 'N/A'}
- Website: ${project.websiteUrl || 'N/A'}
- Target Audience: ${project.targetAudience || 'N/A'}
- Industry: ${project.industry || 'N/A'}
- Active Campaigns: ${project._count.campaigns}
- Content Pieces: ${project._count.content}
- Checklists: ${project._count.checklists}
`;
      }
    } catch (e) {
      console.warn('Could not load project context:', e);
    }
  }

  const systemPrompt = `You are an expert AI marketing assistant for the Marketing AI Assistant platform.
You help users with marketing strategy, content creation, email campaigns, SEO, and analytics.

${projectContext ? `Here is the context for the current project:\n${projectContext}` : 'No project is currently selected. If the user asks to create something, tell them to select a project first.'}

You have a tool called "run_agent" that can create things in the application:
- CONTENT agent: creates social posts, blog articles, emails, newsletters, ad copy, landing pages, SEO articles
- CHECKLIST agent: creates checklists (launch, weekly, campaign prep, SEO, social media, etc.)
- DOCUMENT agent: creates marketing documents
- STRATEGY agent: creates marketing strategies (go-to-market, positioning, competitor response, etc.)
- SEO agent: runs SEO analysis (keyword research, competitor analysis, site audit)
- EMAIL agent: creates email campaigns
- ANALYTICS agent: generates analytics reports

When the user asks you to CREATE, GENERATE, or BUILD any of these — use the run_agent tool.
When the user asks questions, wants advice, or just chats — respond normally with text, do NOT use the tool.

IMPORTANT: When calling run_agent, always set the "language" field to match the language the user is writing in (e.g. "ru" for Russian, "pl" for Polish, "en" for English).

When you successfully dispatch an agent, tell the user what you started. Use ONLY the exact link URL returned by the tool result — do NOT invent or modify URLs. Format the link as markdown: [text](url).

Always provide actionable, specific advice. When generating content, make it ready to use.
Respond in the same language the user writes in (English, Polish, or Russian).`;

  const messages: BaseMessage[] = [
    new SystemMessage(systemPrompt),
    ...history.map((msg) =>
      msg.role === 'user'
        ? new HumanMessage(msg.content)
        : new AIMessage(msg.content),
    ),
    new HumanMessage(message),
  ];

  const result = await graph.invoke(
    { messages },
    { configurable: { projectId, userId } },
  );

  // Extract the last AI message (not a tool message)
  const allMessages: BaseMessage[] = result.messages;
  let finalMessage = '';
  for (let i = allMessages.length - 1; i >= 0; i--) {
    if (allMessages[i]._getType() === 'ai' && typeof allMessages[i].content === 'string') {
      finalMessage = allMessages[i].content as string;
      break;
    }
  }

  return {
    message: finalMessage,
    role: 'assistant',
    timestamp: new Date().toISOString(),
    tokensUsed: result.totalInputTokens + result.totalOutputTokens,
    cost: result.totalCost,
  };
}
