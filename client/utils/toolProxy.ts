import { executeCloudTool } from './cloudTools';
import { isAvailable } from './toolRegistry';
import { buildUnavailableHint } from './standalonePrompt';
import { parseToolCall } from './localAgentLoop';
import { ensureDecisionConsent } from './liquidDecisionConsent';
import { estimateDecisionInput, validateAndPrepareDecisionRequest } from './providers/liquidDecisions';
import { formatLiquidDecisionCallTag } from './liquidDecisionTool';
import { useConfigStore } from '../store/useConfigStore';
import type { LiquidSystemOneRequest } from '../types/liquidDecisions';

function generateLocalRequestId(): string {
  return 'req_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
}

/**
 * Invokes one tool and returns the text to show to the model/user.
 * Standalone (local/cloud) tools run in-process; server tools go through the
 * backend proxy when an API URL is configured.
 */
async function dispatchTool(
  toolName: string,
  parsedArgs: Record<string, any>,
  threadId: string,
  apiUrl?: string,
  apiKey?: string,
  connectionMode: 'server' | 'local' | 'cloud' = 'server'
): Promise<string> {
  let responseText = '';

  // Standalone / client execution path (local or cloud modes, or when no server API URL)
  if (connectionMode !== 'server' || !apiUrl) {
    const mode = connectionMode === 'cloud' ? 'cloud' : 'local';
    if (isAvailable(toolName, mode) || isAvailable(toolName, 'local')) {
      const res = await executeCloudTool(toolName, { ...parsedArgs, conversation_id: threadId });
      responseText = res.output;
    } else if (isAvailable(toolName, 'server')) {
      responseText = buildUnavailableHint(toolName);
    } else {
      responseText = `Error: Unknown tool "${toolName}".`;
    }
    return responseText;
  }

  let effectiveArgs = parsedArgs;
  if (toolName === 'liquid_decision' && parsedArgs.decision_consent !== true) {
    try {
      const cfg = useConfigStore.getState();
      const rawQuestions =
        typeof parsedArgs.questions === 'string'
          ? JSON.parse(parsedArgs.questions)
          : parsedArgs.questions;
      const model =
        typeof parsedArgs.model === 'string' && parsedArgs.model.trim()
          ? parsedArgs.model.trim()
          : cfg.liquidDecisionModel || 'd1.2';
      const req: LiquidSystemOneRequest = {
        model,
        questions: rawQuestions,
        ...(parsedArgs.state !== undefined ? { state: parsedArgs.state } : {}),
        ...(Array.isArray(parsedArgs.images) ? { images: parsedArgs.images } : {}),
        ...(Array.isArray(parsedArgs.audio) ? { audio: parsedArgs.audio } : {}),
      };
      const { payload } = validateAndPrepareDecisionRequest({ request: req });
      const estimate = estimateDecisionInput({ request: payload });
      const questionEntries = Object.values(payload.questions);
      const consent = await ensureDecisionConsent({
        executionMode: 'cloud',
        model: payload.model,
        estimate,
        questionCount: questionEntries.length,
        questionTypes: Array.from(new Set(questionEntries.map((q) => q.type))),
      });
      if (!consent.approved) {
        return JSON.stringify({
          ok: false,
          blockedByConsent: true,
          error: consent.reason || 'Decision execution cancelled by user.',
          errorType: 'consent_denied',
        });
      }
      effectiveArgs = { ...parsedArgs, decision_consent: true };
    } catch (err: any) {
      return JSON.stringify({
        ok: false,
        error: err?.message || String(err),
        errorType: err?.name || 'LiquidDecisionError',
      });
    }
  }

  const requestId = generateLocalRequestId();
  try {
    const response = await fetch(`${apiUrl}/api/tools/invoke`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey || ''}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({
        conversation_id: threadId,
        tool_name: toolName,
        arguments: effectiveArgs,
        request_id: requestId,
      }),
    });

    if (!response.ok) {
      responseText = `Error: Tool execution failed with status ${response.status}`;
    } else {
      const data = await response.json();
      if (data.status === 'error') {
        responseText = `Error: ${data.error?.message || 'Tool execution failed'}`;
      } else {
        responseText = typeof data.result === 'string' ? data.result : JSON.stringify(data.result);
      }
    }
  } catch (error: any) {
    console.error(`Error invoking tool ${toolName}:`, error);
    responseText = `Error: ${error?.message || 'Network error invoking tool proxy'}`;
  }
  return responseText;
}

/**
 * Detects and runs a Needle (.cact) JSON tool call.
 *
 * Needle declares its tools natively (tools_json at init) and answers with
 * `{type:'call', function_calls:[{name, arguments}], confidence}` — or the flat
 * `{name, arguments}` mock shape — never the `<call>` XML the compiled prompt
 * asks GGUF/LiteRT models for (#295). Without this branch the call renders as
 * plain assistant text and no device action is ever executed. Parsing reuses
 * `parseToolCall` so the two paths cannot drift; it also maps `app`/`level`/
 * `key`/`text` arguments onto the executor's target/value slots.
 *
 * A refusal envelope (`function_calls: []`) and JSON that is not a tool call
 * (e.g. echoed schemas) return `null` — nothing is executed.
 */
function readNeedleToolCall(
  content: string
): { toolName: string; args: Record<string, any>; raw: string } | null {
  const call = parseToolCall(content);
  if (!call || !call.toolName) return null;

  const args: Record<string, any> = { ...(call.arguments || {}) };
  if (call.target !== undefined) args.target = call.target;
  if (call.value !== undefined) args.value = call.value;

  return { toolName: call.toolName, args, raw: call.raw };
}

export async function parseAndExecuteTools(
  content: string,
  threadId: string,
  apiUrl?: string,
  apiKey?: string,
  connectionMode: 'server' | 'local' | 'cloud' = 'server'
): Promise<{ hasInvocations: boolean; updatedContent: string }> {
  // Regex to match call blocks: <call name="tool_name">JSON_ARGS</call>
  const callRegex = /<call name="([^"]+)">([\s\S]*?)<\/call>/g;
  
  let match;
  let updatedContent = content;
  let hasInvocations = false;
  
  // Collect all matches to avoid regex index mutation issues while editing string
  const callBlocks: { fullMatch: string; toolName: string; rawArgs: string }[] = [];
  
  // Use a clean loop to extract all calls first
  callRegex.lastIndex = 0;
  while ((match = callRegex.exec(content)) !== null) {
    callBlocks.push({
      fullMatch: match[0],
      toolName: match[1],
      rawArgs: match[2],
    });
  }

  if (callBlocks.length > 0) {
    hasInvocations = true;
  }

  for (const block of callBlocks) {
    const rawArgs = block.rawArgs.trim();
    let parsedArgs: Record<string, any> = {};
    if (rawArgs.length > 0) {
      try {
        const parsed = JSON.parse(rawArgs);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedArgs = parsed;
        } else {
          // `<call name="x">Some text</call>` — a model that ignored the JSON
          // instruction. Keep the text as `args.text` so tools that accept plain
          // language (e.g. run_device_automation) can still use it.
          parsedArgs = { text: String(parsed) };
        }
      } catch (e) {
        console.warn(`Failed to parse arguments for tool ${block.toolName}:`, e);
        // Silently dropping the body made `run_device_automation` unreachable
        // for models that emit prose instead of JSON (#277 review).
        parsedArgs = { text: rawArgs };
      }
    }

    const responseText = await dispatchTool(
      block.toolName,
      parsedArgs,
      threadId,
      apiUrl,
      apiKey,
      connectionMode
    );

    if (block.toolName === 'liquid_decision') {
      const cardBlock = formatLiquidDecisionCallTag(parsedArgs, responseText);
      updatedContent = updatedContent.replace(block.fullMatch, () => cardBlock);
    } else {
      const responseBlock = `<response name="${block.toolName}">\n${responseText}\n</response>`;
      // A function replacer keeps `$&`/`$1` in tool output literal — a string
      // replacement would expand them into the matched call text.
      updatedContent = updatedContent.replace(block.fullMatch, () => `${block.fullMatch}\n${responseBlock}`);
    }
  }

  // No XML call: a Needle engine may have answered with its JSON envelope.
  // Only local mode runs Needle, so server/cloud prose containing JSON is left
  // untouched (the backend has its own tool protocol).
  if (!hasInvocations && connectionMode === 'local') {
    const needleCall = readNeedleToolCall(content);
    if (needleCall) {
      const responseText = await dispatchTool(
        needleCall.toolName,
        needleCall.args,
        threadId,
        apiUrl,
        apiKey,
        connectionMode
      );
      if (needleCall.toolName === 'liquid_decision') {
        const cardBlock = formatLiquidDecisionCallTag(needleCall.args, responseText);
        updatedContent = updatedContent.replace(needleCall.raw, () => cardBlock);
      } else {
        updatedContent = updatedContent.replace(
          needleCall.raw,
          () => `${needleCall.raw}\n<response name="${needleCall.toolName}">\n${responseText}\n</response>`
        );
      }
      hasInvocations = true;
    }
  }

  return {
    hasInvocations,
    updatedContent,
  };
}
