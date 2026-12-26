import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__dirname, '..');

/**
 * 解析持久化数据目录：优先使用 Antigravity 注入的 --data-dir 或 PLUGIN_DATA 环境变量，
 * 保证 MCP Server 与 Hook 脚本读写完全一致的 state.json。
 */
export function resolveDataDir(cliDataDir = '') {
  const candidate =
    cliDataDir ||
    process.env.PLUGIN_DATA ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'plugin-data', 'deep-study-panel');
  fs.mkdirSync(candidate, { recursive: true });
  return candidate;
}

export function getStatePath(dataDir) {
  return path.join(dataDir, 'state.json');
}

function defaultState() {
  return {
    version: 1,
    activeConversationId: null,
    globalAutoPin: false, // 1A 默认按需按钮开启，不打扰普通对话
    tabSeq: 0,
    conversations: {},
  };
}

export function loadState(dataDir) {
  const filePath = getStatePath(dataDir);
  if (!fs.existsSync(filePath)) return defaultState();
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaultState();
    return {
      ...defaultState(),
      ...parsed,
      conversations:
        parsed.conversations && typeof parsed.conversations === 'object'
          ? parsed.conversations
          : {},
    };
  } catch {
    return defaultState();
  }
}

export function saveState(dataDir, state) {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = getStatePath(dataDir);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = JSON.stringify(state, null, 2);
  fs.writeFileSync(tmpPath, payload, 'utf8');

  // Windows 下短暂文件占用重试
  for (let i = 0; i < 6; i++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      if (i === 5) {
        try {
          fs.writeFileSync(filePath, payload, 'utf8');
        } finally {
          try {
            fs.unlinkSync(tmpPath);
          } catch {}
        }
        return;
      }
      const start = Date.now();
      while (Date.now() - start < 25) {
        // 短暂退避
      }
    }
  }
}

/** 从 USER_INPUT 的包装标签中提取干净的用户问题文本 */
export function extractCleanUserPrompt(rawContent) {
  if (typeof rawContent !== 'string') return '';
  const m = rawContent.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const cleaned = m ? m[1] : rawContent;
  return cleaned.replace(/\s+/g, ' ').trim();
}

/** 为回复生成简洁可读的标题摘要 */
export function makeReplySnippet(markdownText, maxLen = 18) {
  if (typeof markdownText !== 'string') return '';
  const plain = markdownText
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' [公式] ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*`_~|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return '';
  return plain.length > maxLen ? `${plain.slice(0, maxLen)}…` : plain;
}

/** 根据 transcript.jsonl 路径优先定位未截断的 transcript_full.jsonl */
export function resolveFullTranscriptPath(transcriptPath) {
  if (!transcriptPath) return null;
  const dir = path.dirname(transcriptPath);
  const fullPath = path.join(dir, 'transcript_full.jsonl');
  if (fs.existsSync(fullPath)) return fullPath;
  if (fs.existsSync(transcriptPath)) return transcriptPath;
  return null;
}

/**
 * 解析 Antigravity 对话记录（transcript_full.jsonl / transcript.jsonl），
 * 提取每一条已完成的可见助手回复及其对应的用户提问。
 */
export function readConversationTranscript(transcriptPath) {
  const actualPath = resolveFullTranscriptPath(transcriptPath);
  if (!actualPath) {
    return { title: '', replies: [], userPrompts: [], fileMtimeMs: 0 };
  }

  let stat;
  try {
    stat = fs.statSync(actualPath);
  } catch {
    return { title: '', replies: [], userPrompts: [], fileMtimeMs: 0 };
  }

  let raw;
  try {
    raw = fs.readFileSync(actualPath, 'utf8');
  } catch {
    return { title: '', replies: [], userPrompts: [], fileMtimeMs: stat.mtimeMs };
  }

  const lines = raw.split(/\r?\n/);
  const replies = [];
  const userPrompts = [];
  let lastUserPrompt = '';

  for (const line of lines) {
    if (!line || !line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (entry.type === 'USER_INPUT' && typeof entry.content === 'string') {
      const prompt = extractCleanUserPrompt(entry.content);
      if (prompt) {
        lastUserPrompt = prompt;
        userPrompts.push(prompt);
      }
      continue;
    }

    if (
      entry.type === 'PLANNER_RESPONSE' &&
      typeof entry.content === 'string' &&
      entry.content.trim().length > 0
    ) {
      const content = entry.content.trim();
      const replyIndex = replies.length + 1;
      replies.push({
        replyIndex,
        stepIndex: typeof entry.step_index === 'number' ? entry.step_index : replyIndex,
        createdAt: entry.created_at || '',
        model: entry.model || '',
        userPrompt: lastUserPrompt,
        content,
        snippet: makeReplySnippet(content, 20),
        preview: makeReplySnippet(content, 88),
      });
    }
  }

  const firstPrompt = userPrompts[0] || '';
  const title = firstPrompt
    ? firstPrompt.length > 28
      ? `${firstPrompt.slice(0, 28)}…`
      : firstPrompt
    : '';

  return {
    title,
    replies,
    userPrompts,
    fileMtimeMs: stat.mtimeMs,
  };
}

/**
 * 自动扫描本机 Antigravity 的 brain 目录，发现最近活跃的对话列表。
 * 即使在插件刚安装、Hook 尚未触发前，也能立即读取当前对话并支持切换历史对话。
 */
export function discoverBrainConversations(limit = 16) {
  const roots = [
    path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
    path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
    path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
  ];

  const found = [];
  for (const brainRoot of roots) {
    if (!fs.existsSync(brainRoot)) continue;
    let dirs = [];
    try {
      dirs = fs.readdirSync(brainRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const convId = d.name;
      const logsDir = path.join(brainRoot, convId, '.system_generated', 'logs');
      const fullFile = path.join(logsDir, 'transcript_full.jsonl');
      const compactFile = path.join(logsDir, 'transcript.jsonl');
      const transcriptPath = fs.existsSync(fullFile)
        ? fullFile
        : fs.existsSync(compactFile)
          ? compactFile
          : null;
      if (!transcriptPath) continue;

      try {
        const st = fs.statSync(transcriptPath);
        found.push({
          conversationId: convId,
          transcriptPath,
          mtimeMs: st.mtimeMs,
        });
      } catch {
        // 跳过不可读项
      }
    }
  }

  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, limit);
}

/** 确保指定对话在 state.conversations 中有结构化记录 */
export function ensureConversationRecord(state, conversationId, transcriptPath = '') {
  if (!conversationId) return null;
  let rec = state.conversations[conversationId];
  if (!rec) {
    rec = {
      conversationId,
      transcriptPath: transcriptPath || '',
      studyEnabled: Boolean(state.globalAutoPin),
      autoPinnedCore: false,
      activeTabId: null,
      pinnedTabs: [],
      updatedAt: Date.now(),
    };
    state.conversations[conversationId] = rec;
  } else if (transcriptPath && rec.transcriptPath !== transcriptPath) {
    rec.transcriptPath = transcriptPath;
  }
  return rec;
}

/**
 * 同步某对话的 transcript 回复，并在满足「学习模式已开启 + 尚未自动固定首条」时
 * 自动固定第 1 条回复为 Tab 1（绝不覆盖后续追问）。
 */
export function syncAndAutoPinConversation(state, conv) {
  if (!conv) return { transcript: { title: '', replies: [], fileMtimeMs: 0 }, changed: false };
  const transcript = readConversationTranscript(conv.transcriptPath);
  let changed = false;

  if (conv.studyEnabled && !conv.autoPinnedCore && transcript.replies.length >= 1) {
    const firstReply = transcript.replies[0];
    const alreadyPinned = conv.pinnedTabs.find(
      (t) => t.replyIndex === firstReply.replyIndex && t.stepIndex === firstReply.stepIndex
    );
    if (!alreadyPinned) {
      const tabId = `tab-${++state.tabSeq}`;
      conv.pinnedTabs.unshift({
        id: tabId,
        replyIndex: firstReply.replyIndex,
        stepIndex: firstReply.stepIndex,
        isCore: true,
        title: firstReply.snippet ? `首条 · ${firstReply.snippet}` : '首条核心回答',
        content: firstReply.content,
        userPrompt: firstReply.userPrompt || '',
        createdAt: firstReply.createdAt || new Date().toISOString(),
      });
      conv.activeTabId = tabId;
    }
    conv.autoPinnedCore = true;
    conv.updatedAt = Date.now();
    changed = true;
  }

  return { transcript, changed };
}

/** 手动固定某条回复为新标签页（若已固定则切换到该标签页，绝不覆盖其他标签） */
export function pinReplyAsTab(state, conv, transcript, replyIndex) {
  if (!conv || !transcript || !transcript.replies.length) return null;
  const resolvedIndex =
    replyIndex === -1 ? transcript.replies.length : Number(replyIndex);
  const reply = transcript.replies.find((r) => r.replyIndex === resolvedIndex);
  if (!reply) return null;

  const existing = conv.pinnedTabs.find(
    (t) => t.replyIndex === reply.replyIndex && t.stepIndex === reply.stepIndex
  );
  if (existing) {
    conv.activeTabId = existing.id;
    conv.updatedAt = Date.now();
    return { tab: existing, alreadyExisted: true };
  }

  const isCore = reply.replyIndex === 1 && !conv.pinnedTabs.some((t) => t.isCore);
  const tabId = `tab-${++state.tabSeq}`;
  const tab = {
    id: tabId,
    replyIndex: reply.replyIndex,
    stepIndex: reply.stepIndex,
    isCore,
    title: isCore
      ? reply.snippet
        ? `首条 · ${reply.snippet}`
        : '首条核心回答'
      : reply.snippet
        ? `#${reply.replyIndex} · ${reply.snippet}`
        : `回复 #${reply.replyIndex}`,
    content: reply.content,
    userPrompt: reply.userPrompt || '',
    createdAt: reply.createdAt || new Date().toISOString(),
  };

  conv.pinnedTabs.push(tab);
  conv.activeTabId = tabId;
  if (reply.replyIndex === 1) {
    conv.autoPinnedCore = true;
  }
  conv.updatedAt = Date.now();
  return { tab, alreadyExisted: false };
}

/** 固定自定义 Markdown 笔记（供 Agent 主动调用 open_study_panel 时直接写入） */
export function pinCustomMarkdownTab(state, conv, markdown, title = '') {
  if (!conv || !markdown || !markdown.trim()) return null;
  const trimmed = markdown.trim();
  const isCore = conv.pinnedTabs.length === 0 && !conv.autoPinnedCore;
  const snippet = title.trim() || makeReplySnippet(trimmed, 18) || '核心回答';
  const tabId = `tab-${++state.tabSeq}`;
  const tab = {
    id: tabId,
    replyIndex: isCore ? 1 : conv.pinnedTabs.length + 1,
    stepIndex: -1,
    isCore,
    title: isCore ? `首条 · ${snippet}` : snippet,
    content: trimmed,
    userPrompt: '',
    createdAt: new Date().toISOString(),
  };
  conv.pinnedTabs.push(tab);
  conv.activeTabId = tabId;
  if (isCore) conv.autoPinnedCore = true;
  conv.updatedAt = Date.now();
  return tab;
}

/** 组装返回给前端 UI 的完整视图快照 + 轻量级 versionHash（用于前端无闪烁轮询） */
export function buildViewPayload(dataDir, requestedConversationId = '') {
  const state = loadState(dataDir);
  const discovered = discoverBrainConversations(16);

  // 将扫描到的最新对话合并入映射，补齐缺失的 transcriptPath
  for (const item of discovered) {
    const existing = state.conversations[item.conversationId];
    if (existing) {
      if (!existing.transcriptPath) existing.transcriptPath = item.transcriptPath;
    }
  }

  // 解析当前目标对话 ID：显式指定 > state.activeConversationId > 最近修改的 brain 对话
  let targetId = requestedConversationId || state.activeConversationId || '';
  if (!targetId && discovered.length > 0) {
    targetId = discovered[0].conversationId;
    state.activeConversationId = targetId;
  }

  let conv = null;
  let transcript = { title: '', replies: [], fileMtimeMs: 0 };
  let stateDirty = false;

  if (targetId) {
    const discoveredMatch = discovered.find((d) => d.conversationId === targetId);
    const prevExists = Boolean(state.conversations[targetId]);
    conv = ensureConversationRecord(
      state,
      targetId,
      discoveredMatch ? discoveredMatch.transcriptPath : ''
    );
    if (!prevExists) stateDirty = true;

    const synced = syncAndAutoPinConversation(state, conv);
    transcript = synced.transcript;
    if (synced.changed) stateDirty = true;
  }

  if (stateDirty) {
    saveState(dataDir, state);
  }

  // 构建近期对话列表（用于顶部下拉切换）
  const seenIds = new Set();
  const recentConversations = [];
  const candidates = [];

  for (const d of discovered) {
    candidates.push({
      conversationId: d.conversationId,
      transcriptPath: d.transcriptPath,
      mtimeMs: d.mtimeMs,
    });
    seenIds.add(d.conversationId);
  }
  for (const [cid, rec] of Object.entries(state.conversations)) {
    if (!seenIds.has(cid)) {
      candidates.push({
        conversationId: cid,
        transcriptPath: rec.transcriptPath || '',
        mtimeMs: rec.updatedAt || 0,
      });
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const c of candidates.slice(0, 12)) {
    const rec = state.conversations[c.conversationId];
    const tInfo =
      c.conversationId === targetId
        ? transcript
        : readConversationTranscript(c.transcriptPath);
    recentConversations.push({
      conversationId: c.conversationId,
      title: tInfo.title || `对话 ${c.conversationId.slice(0, 8)}`,
      replyCount: tInfo.replies.length,
      pinnedCount: rec ? rec.pinnedTabs.length : 0,
      studyEnabled: rec ? Boolean(rec.studyEnabled) : Boolean(state.globalAutoPin),
      isActive: c.conversationId === targetId,
    });
  }

  const repliesSummary = transcript.replies.map((r) => ({
    replyIndex: r.replyIndex,
    stepIndex: r.stepIndex,
    createdAt: r.createdAt,
    snippet: r.snippet,
    preview: r.preview,
    userPrompt: r.userPrompt ? r.userPrompt.slice(0, 60) : '',
    isPinned: Boolean(
      conv &&
        conv.pinnedTabs.some(
          (t) => t.replyIndex === r.replyIndex && t.stepIndex === r.stepIndex
        )
    ),
  }));

  const payloadCore = {
    conversationId: targetId || null,
    conversationTitle: transcript.title || (targetId ? `对话 ${targetId.slice(0, 8)}` : '未检测到活跃对话'),
    studyEnabled: conv ? Boolean(conv.studyEnabled) : false,
    autoPinnedCore: conv ? Boolean(conv.autoPinnedCore) : false,
    globalAutoPin: Boolean(state.globalAutoPin),
    activeTabId: conv ? conv.activeTabId : null,
    tabs: conv ? conv.pinnedTabs : [],
    replies: repliesSummary,
    recentConversations,
  };

  const versionHash = crypto
    .createHash('sha1')
    .update(JSON.stringify(payloadCore))
    .digest('hex')
    .slice(0, 12);

  return {
    ...payloadCore,
    versionHash,
  };
}
