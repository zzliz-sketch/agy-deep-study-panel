/**
 * Antigravity MCP App Server (Zero-Dependency Stdio JSON-RPC 2.0)
 * 提供：
 * - Resource: ui://deep-study-panel/app.html (MIME: text/html;profile=mcp-app)
 * - Model Tool: open_study_panel (带 aux_pane 入口，支持从右侧栏 "+" 按钮或对话直接打开)
 * - App-only Tools (visibility: ["app"]):
 *     app_get_state, app_toggle_study_mode, app_pin_reply,
 *     app_close_tab, app_clear_tabs, app_switch_conversation, app_select_tab
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  PLUGIN_ROOT,
  resolveDataDir,
  loadState,
  saveState,
  ensureConversationRecord,
  syncAndAutoPinConversation,
  readConversationTranscript,
  pinReplyAsTab,
  pinCustomMarkdownTab,
  buildViewPayload,
  discoverBrainConversations,
} from './store.mjs';

const APP_URI = 'ui://deep-study-panel/app.html';
const APP_MIME = 'text/html;profile=mcp-app';
const BUNDLE_HTML_PATH = path.join(PLUGIN_ROOT, 'dist', 'app.bundle.html');

// 解析命令行参数 --data-dir=...
let cliDataDir = '';
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--data-dir=')) {
    cliDataDir = arg.slice('--data-dir='.length);
  }
}
const DATA_DIR = resolveDataDir(cliDataDir);

function readUiHtml() {
  if (!fs.existsSync(BUNDLE_HTML_PATH)) {
    return '<!doctype html><html><body><h3>Deep Study Panel bundle missing. Please run bin/build-ui.mjs.</h3></body></html>';
  }
  return fs.readFileSync(BUNDLE_HTML_PATH, 'utf8');
}

const TOOLS = [
  {
    name: 'open_study_panel',
    title: '深度学习面板',
    description:
      '打开右侧「深度学习延申面板」（aux_pane）。可选开启深度学习自动固定首条模式，或将指定回复固定为右侧新标签页。所有参数均可选。',
    inputSchema: {
      type: 'object',
      properties: {
        enable_study_mode: {
          type: 'boolean',
          description: '是否同时为当前对话开启深度学习自动固定首条模式。',
        },
        pin_reply_index: {
          type: 'integer',
          description: '可选：立即将当前对话的第 N 条回复（1 起，-1 表示最新一条）固定为右侧标签页。',
        },
        pin_custom_markdown: {
          type: 'string',
          description: '可选：直接将一段核心解答 Markdown/LaTeX 固定为右侧标签页。',
        },
        title: {
          type: 'string',
          description: '可选：配合 pin_custom_markdown 使用的标签页简短标题。',
        },
        conversation_id: {
          type: 'string',
          description: '可选：指定对话 ID，默认自动跟随当前活跃对话。',
        },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          {
            type: 'aux_pane',
            title: '深度学习面板',
          },
        ],
      },
    },
  },
  {
    name: 'app_get_state',
    title: 'Get study panel state',
    description: 'Internal app tool: read current study panel state and replies.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_toggle_study_mode',
    title: 'Toggle study mode',
    description: 'Internal app tool: toggle per-conversation study mode or global auto-pin default.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: { type: 'string' },
        enabled: { type: 'boolean' },
        global_auto_pin: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_pin_reply',
    title: 'Pin reply to tab',
    description: 'Internal app tool: pin a specific reply index as a new tab.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: { type: 'string' },
        reply_index: { type: 'integer' },
      },
      required: ['reply_index'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_select_tab',
    title: 'Select active tab',
    description: 'Internal app tool: persist active tab selection.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: { type: 'string' },
        tab_id: { type: 'string' },
      },
      required: ['tab_id'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_close_tab',
    title: 'Close tab',
    description: 'Internal app tool: close a single pinned tab.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: { type: 'string' },
        tab_id: { type: 'string' },
      },
      required: ['tab_id'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_clear_tabs',
    title: 'Clear all tabs',
    description: 'Internal app tool: clear all pinned tabs for the conversation without re-triggering auto-pin.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_switch_conversation',
    title: 'Switch conversation view',
    description: 'Internal app tool: switch panel to another conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: { type: 'string' },
      },
      required: ['conversation_id'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
];

function resolveTargetConversation(state, requestedId) {
  const discovered = discoverBrainConversations(16);
  let targetId = requestedId || state.activeConversationId || '';
  if (!targetId && discovered.length > 0) {
    targetId = discovered[0].conversationId;
    state.activeConversationId = targetId;
  }
  if (!targetId) return null;
  const hit = discovered.find((d) => d.conversationId === targetId);
  return ensureConversationRecord(state, targetId, hit ? hit.transcriptPath : '');
}

function handleToolCall(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  if (name === 'open_study_panel') {
    const state = loadState(DATA_DIR);
    const conv = resolveTargetConversation(state, args.conversation_id);

    if (conv) {
      if (typeof args.enable_study_mode === 'boolean') {
        conv.studyEnabled = args.enable_study_mode;
      }
      if (typeof args.pin_custom_markdown === 'string' && args.pin_custom_markdown.trim()) {
        pinCustomMarkdownTab(state, conv, args.pin_custom_markdown, args.title || '');
      }
      if (typeof args.pin_reply_index === 'number') {
        const transcript = readConversationTranscript(conv.transcriptPath);
        pinReplyAsTab(state, conv, transcript, args.pin_reply_index);
      }
      syncAndAutoPinConversation(state, conv);
      conv.updatedAt = Date.now();
      saveState(DATA_DIR, state);
    }

    const view = buildViewPayload(DATA_DIR, conv ? conv.conversationId : '');
    // 保持返回给模型轨迹的 structuredContent 精简（远小于 1 MiB 限制），完整正文由前端经 app_get_state 拉取
    return {
      content: [
        {
          type: 'text',
          text: `已打开右侧「深度学习面板」（当前对话：${view.conversationTitle}，学习模式：${
            view.studyEnabled ? '已开启' : '未开启'
          }，已固定标签页：${view.tabs.length} 个）。`,
        },
      ],
      structuredContent: {
        conversationId: view.conversationId,
        studyEnabled: view.studyEnabled,
        tabCount: view.tabs.length,
        versionHash: view.versionHash,
      },
    };
  }

  if (name === 'app_get_state') {
    const view = buildViewPayload(DATA_DIR, args.conversation_id || '');
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: view,
    };
  }

  if (name === 'app_toggle_study_mode') {
    const state = loadState(DATA_DIR);
    if (typeof args.global_auto_pin === 'boolean') {
      state.globalAutoPin = args.global_auto_pin;
    }
    const conv = resolveTargetConversation(state, args.conversation_id);
    if (conv && typeof args.enabled === 'boolean') {
      conv.studyEnabled = args.enabled;
      if (args.enabled) {
        syncAndAutoPinConversation(state, conv);
      }
      conv.updatedAt = Date.now();
    }
    saveState(DATA_DIR, state);
    const view = buildViewPayload(DATA_DIR, conv ? conv.conversationId : '');
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: view,
    };
  }

  if (name === 'app_pin_reply') {
    const state = loadState(DATA_DIR);
    const conv = resolveTargetConversation(state, args.conversation_id);
    if (conv) {
      const transcript = readConversationTranscript(conv.transcriptPath);
      pinReplyAsTab(state, conv, transcript, Number(args.reply_index));
      saveState(DATA_DIR, state);
    }
    const view = buildViewPayload(DATA_DIR, conv ? conv.conversationId : '');
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: view,
    };
  }

  if (name === 'app_select_tab') {
    const state = loadState(DATA_DIR);
    const conv = resolveTargetConversation(state, args.conversation_id);
    if (conv && args.tab_id) {
      if (conv.pinnedTabs.some((t) => t.id === args.tab_id)) {
        conv.activeTabId = args.tab_id;
        saveState(DATA_DIR, state);
      }
    }
    const view = buildViewPayload(DATA_DIR, conv ? conv.conversationId : '');
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: view,
    };
  }

  if (name === 'app_close_tab') {
    const state = loadState(DATA_DIR);
    const conv = resolveTargetConversation(state, args.conversation_id);
    if (conv && args.tab_id) {
      const idx = conv.pinnedTabs.findIndex((t) => t.id === args.tab_id);
      if (idx !== -1) {
        conv.pinnedTabs.splice(idx, 1);
        if (conv.activeTabId === args.tab_id) {
          const next = conv.pinnedTabs[Math.min(idx, conv.pinnedTabs.length - 1)];
          conv.activeTabId = next ? next.id : null;
        }
        conv.updatedAt = Date.now();
        saveState(DATA_DIR, state);
      }
    }
    const view = buildViewPayload(DATA_DIR, conv ? conv.conversationId : '');
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: view,
    };
  }

  if (name === 'app_clear_tabs') {
    const state = loadState(DATA_DIR);
    const conv = resolveTargetConversation(state, args.conversation_id);
    if (conv) {
      conv.pinnedTabs = [];
      conv.activeTabId = null;
      // 保持 autoPinnedCore = true，避免清空后后续追问又误覆盖右侧面板
      conv.autoPinnedCore = true;
      conv.updatedAt = Date.now();
      saveState(DATA_DIR, state);
    }
    const view = buildViewPayload(DATA_DIR, conv ? conv.conversationId : '');
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: view,
    };
  }

  if (name === 'app_switch_conversation') {
    const state = loadState(DATA_DIR);
    if (args.conversation_id) {
      state.activeConversationId = args.conversation_id;
      resolveTargetConversation(state, args.conversation_id);
      saveState(DATA_DIR, state);
    }
    const view = buildViewPayload(DATA_DIR, args.conversation_id || '');
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: view,
    };
  }

  throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 });
}

function sendJsonRpc(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  try {
    if (method === 'initialize') {
      const clientProto = params && params.protocolVersion ? params.protocolVersion : '2025-03-26';
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientProto,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: 'deep-study-panel',
            version: '1.0.0',
          },
        },
      });
    }

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return;
    }

    if (method === 'ping') {
      if (!isNotification) sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS },
      });
    }

    if (method === 'tools/call') {
      const toolName = params && params.name;
      const toolArgs = params && params.arguments;
      const result = handleToolCall(toolName, toolArgs);
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result,
      });
    }

    if (method === 'resources/list') {
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: APP_URI,
              name: 'Deep Study Panel UI',
              description: 'Antigravity 右侧深度学习延申面板交互界面',
              mimeType: APP_MIME,
            },
          ],
        },
      });
    }

    if (method === 'resources/read') {
      const uri = params && params.uri;
      if (uri !== APP_URI) {
        return sendJsonRpc({
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: `Resource not found: ${uri}` },
        });
      }
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri: APP_URI,
              mimeType: APP_MIME,
              text: readUiHtml(),
              _meta: {
                ui: {
                  prefersBorder: false,
                  csp: {
                    resourceDomains: ['https://cdn.jsdelivr.net'],
                  },
                },
              },
            },
          ],
        },
      });
    }

    if (!isNotification) {
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (!isNotification) {
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        error: {
          code: err.code || -32603,
          message: err.message || 'Internal server error',
        },
      });
    }
  }
}

// Stdio newline-delimited JSON-RPC framing
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nlIdx;
  while ((nlIdx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, nlIdx).trim();
    buffer = buffer.slice(nlIdx + 1);
    if (!line) continue;
    try {
      handleMessage(JSON.parse(line));
    } catch (err) {
      process.stderr.write(`[deep-study-panel server] JSON parse error: ${err.message}\n`);
    }
  }
});

process.stdin.on('end', () => {
  process.exit(0);
});
