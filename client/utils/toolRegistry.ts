import type { ConnectionMode } from '../types/connection';

export interface ToolParameter {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'any'
  description: string
  required?: boolean
  enum?: string[]
}

export interface ToolDefinition {
  name: string
  description: string
  requiresServer: boolean
  availableInLocal: boolean
  availableInCloud: boolean
  needsApiKey?: boolean
  needsShizuku?: boolean
  standaloneReady?: boolean
  parameters?: Record<string, ToolParameter>
}

export interface StandaloneCapabilities {
  hasTavilyKey?: boolean
  hasShizuku?: boolean
}

const device = (
  name: string,
  description: string,
  parameters?: Record<string, ToolParameter>,
  needsShizuku = false
): ToolDefinition => ({
  name,
  description,
  requiresServer: false,
  availableInLocal: true,
  availableInCloud: true,
  parameters,
  needsShizuku: needsShizuku || undefined,
})

const serverOnly = (name: string, description: string): ToolDefinition => ({
  name,
  description,
  requiresServer: true,
  availableInLocal: false,
  availableInCloud: false,
})

export const TOOL_REGISTRY: ToolDefinition[] = [
  { ...serverOnly('run_python_code', 'Executes Python in a sandboxed server environment.'), needsApiKey: true },
  {
    name: 'generate_image',
    description: 'Generates an image from a text prompt using on-device Stable Diffusion.',
    requiresServer: false,
    availableInLocal: true,
    availableInCloud: true,
    standaloneReady: true,
    parameters: {
      prompt: { type: 'string', description: 'Detailed prompt describing the image to generate.', required: true },
      negative_prompt: { type: 'string', description: 'Negative prompt specifying elements to avoid.', required: false },
      steps: { type: 'number', description: 'Inference step count (default 20, or 4 for LCM).', required: false },
      seed: { type: 'number', description: 'Optional integer seed for reproducible generation.', required: false },
    },
  },
  {
    name: 'liquid_decision',
    description:
      'Runs zero-token structured decision, classification, scoring, extraction, or grounding via Liquid d1 (cloud or on-device). Supports all 9 question types: noul, choice, score, text, number, date, spans, box, boxes.',
    requiresServer: false,
    availableInLocal: true,
    availableInCloud: true,
    standaloneReady: true,
    parameters: {
      questions: {
        type: 'object',
        description:
          'Map of question IDs to schemas ({type: noul|choice|score|text|number|date|spans|box|boxes, instructions, criteria, ...}).',
        required: true,
      },
      state: {
        type: 'any',
        description: 'Input text, JSON object/string, or multimodal content array to evaluate.',
        required: false,
      },
      model: {
        type: 'string',
        description: 'Optional decision model override (e.g. d1.2, d1.2-ultra, Liquid d1-omni 600M (GGUF)).',
        required: false,
      },
      images: {
        type: 'array',
        description: 'Optional array of base64 data URIs or {content_type, base64} images (max 8).',
        required: false,
      },
      audio: {
        type: 'array',
        description: 'Optional array of base64 data URIs or {content_type, base64} audio clips (max 8, <=300s).',
        required: false,
      },
      image_specs: {
        type: 'array',
        description: 'Optional image metadata specs ({width, height}).',
        required: false,
      },
      audio_specs: {
        type: 'array',
        description: 'Optional audio metadata specs ({duration_seconds}).',
        required: false,
      },
      execution_mode: {
        type: 'string',
        description: 'Where to evaluate: auto, cloud, or local.',
        enum: ['auto', 'cloud', 'local'],
        required: false,
      },
    },
  },
  {
    name: 'web_search',
    description: 'Search the web for up-to-date information on a query.',
    requiresServer: false,
    availableInLocal: true,
    availableInCloud: true,
    needsApiKey: true,
    parameters: { query: { type: 'string', description: 'Concise keyword query.', required: true } },
  },
  {
    name: 'save_user_memory',
    description: 'Saves a permanent fact about the user into long-term memory.',
    requiresServer: false,
    availableInLocal: true,
    availableInCloud: true,
    standaloneReady: true,
    parameters: {
      conversation_id: { type: 'string', description: 'Active conversation id (optional, defaults to current conversation).', required: false },
      fact: { type: 'string', description: 'Single independent fact.', required: true },
    },
  },
  {
    name: 'delete_user_memory',
    description: 'Removes a fact from long-term memory.',
    requiresServer: false,
    availableInLocal: true,
    availableInCloud: true,
    standaloneReady: true,
    parameters: {
      conversation_id: { type: 'string', description: 'Active conversation id (optional, defaults to current conversation).', required: false },
      fact: { type: 'string', description: 'Fact to forget.', required: true },
    },
  },
  serverOnly('send_status_message', 'Sends a Telegram status message via server infra.'),
  {
    name: 'webview_browser',
    description: 'Browser automation inside the client WebView (navigate/click/fill/extract).',
    requiresServer: false,
    availableInLocal: true,
    availableInCloud: true,
    standaloneReady: false,
  },
  serverOnly('save_briefing_watch_item', 'Saves a briefing watch item via server cron.'),
  serverOnly('gmail_send_email', 'Sends Gmail via server-side OAuth.'),
  serverOnly('gmail_read_emails', 'Reads Gmail via server-side OAuth.'),
  serverOnly('calendar_list_events', 'Lists Calendar events via server-side OAuth.'),
  serverOnly('calendar_create_event', 'Creates Calendar events via server-side OAuth.'),
  device('device_screen_read', 'Reads the current screen hierarchy and visible text.'),
  {
    // Planner -> worker bridge: a larger local LLM (Gemma/Qwen/DeepSeek) plans,
    // this tool hands one self-contained step to the Needle device agent, which
    // emits the concrete device_* calls and executes them. Not named `device_*`
    // on purpose: it is a task, not a single device action.
    name: 'run_device_automation',
    description:
      'Delegate a self-contained on-device automation task to the Needle device agent (it reads the screen, taps, types, opens apps). Use this for ANY action inside a phone app; do not guess coordinates yourself.',
    requiresServer: false,
    availableInLocal: true,
    availableInCloud: true,
    standaloneReady: true,
    parameters: {
      instruction: {
        type: 'string',
        description:
          'Self-contained task in plain language, e.g. "Open Settings and turn on Wi-Fi".',
        required: true,
      },
      max_steps: {
        type: 'number',
        description: 'Optional step budget (default 15).',
        required: false,
      },
    },
  },
  device('device_tap', 'Taps an element or coordinate.', {
    target: { type: 'string', description: 'Resource id, text, or x,y.', required: true },
  }),
  device('device_click', 'Alias of device_tap for client compatibility.', {
    target: { type: 'string', description: 'Resource id, text, or x,y.', required: true },
  }),
  device('device_type', 'Types text into a focused field.'),
  device('device_scroll', 'Scrolls in a direction.'),
  device('device_swipe', 'Swipes in a direction.'),
  device('device_press_key', 'Presses a system key (BACK/HOME/ENTER).'),
  device('device_open_app', 'Opens an app by name or package.', {
    target: { type: 'string', description: 'Package name or app label to launch.', required: true },
  }),
  device('device_set_volume', 'Sets volume level 0-100.', {
    target: { type: 'number', description: 'Volume level percent (0-100).', required: true },
  }),
  device('device_set_brightness', 'Sets screen brightness level 0-100.', {
    target: { type: 'number', description: 'Brightness level percent (0-100).', required: true },
  }),
  device('device_set_alarm', 'Sets an alarm (time HH:MM) or timer (seconds).', {
    target: { type: 'string', description: 'Alarm time (e.g. "07:30") or timer duration.', required: true },
    value: { type: 'string', description: 'Optional label or message.', required: false },
  }),
  device('device_screenshot', 'Takes a screenshot.'),
  device('device_info', 'Battery, screen, OS info.'),
  device('device_call', 'Initiates a phone call to a specified phone number.', {
    target: { type: 'string', description: 'Phone number to call.', required: true },
  }),
  device('device_sms', 'Composes an SMS message to a specified recipient.', {
    target: { type: 'string', description: 'Recipient phone number.', required: true },
    value: { type: 'string', description: 'Message body to send.', required: true },
  }),
  device('device_contact', 'Searches on-device contacts by name query.', {
    target: { type: 'string', description: 'Contact name or search term.', required: false },
  }),
  device('device_app_permission_grant', 'Grants runtime permission via Shizuku.', undefined, true),
  device('device_app_permission_revoke', 'Revokes runtime permission via Shizuku.', undefined, true),
  device('device_setting_put', 'Writes system/secure/global setting via Shizuku.', undefined, true),
  device('device_app_force_stop', 'Force-stops an app via Shizuku.', undefined, true),
  device('device_app_set_state', 'Enables/disables an app via Shizuku.', undefined, true),
  device('device_app_clear_data', 'Clears app data via Shizuku (destructive).', undefined, true),
  device('device_app_install', 'Installs APK via Shizuku.', undefined, true),
  device('device_app_uninstall', 'Uninstalls app via Shizuku (destructive).', undefined, true),
]

export function getTool(name: string): ToolDefinition | undefined {
  if (!name) return undefined
  return TOOL_REGISTRY.find((tool) => tool.name === name)
}

export function filterByMode(mode: ConnectionMode): ToolDefinition[] {
  if (mode === 'server') return [...TOOL_REGISTRY]
  if (mode === 'local') return TOOL_REGISTRY.filter((tool) => tool.availableInLocal)
  if (mode === 'cloud') return TOOL_REGISTRY.filter((tool) => tool.availableInCloud)
  return []
}

export function getUnavailableTools(mode: ConnectionMode): ToolDefinition[] {
  if (mode === 'server') return []
  const available = new Set(filterByMode(mode).map((tool) => tool.name))
  return TOOL_REGISTRY.filter((tool) => !available.has(tool.name))
}

export function filterAvailable(
  mode: ConnectionMode,
  caps: StandaloneCapabilities = {}
): ToolDefinition[] {
  if (mode === 'server') return [...TOOL_REGISTRY]
  return filterByMode(mode).filter((tool) => {
    if (tool.standaloneReady === false) return false
    if (tool.needsShizuku && caps.hasShizuku === false) return false
    if (tool.needsApiKey && mode === 'local' && caps.hasTavilyKey === false) return false
    return true
  })
}

export function isAvailable(toolName: string, mode: ConnectionMode): boolean {
  if (!toolName) return false
  return filterByMode(mode).some((tool) => tool.name === toolName)
}
