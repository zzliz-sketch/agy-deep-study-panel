/**
 * Antigravity Lifecycle Hook (SessionStart / Stop)
 * 职责：
 * 1. 极速记录当前活跃 conversationId 与 transcriptPath；
 * 2. 当该对话已开启深度学习模式（或全局默认开启）且尚未固定首条时，
 *    在首条完整回复生成完毕后自动固定为 Tab 1（后续追问绝不覆盖）；
 * 3. 全程静默、无弹窗、始终 fail-open，绝不阻塞主对话流程。
 */
import {
  resolveDataDir,
  loadState,
  saveState,
  ensureConversationRecord,
  syncAndAutoPinConversation,
} from './store.mjs';

async function readStdin() {
  return new Promise((resolve) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
    });
    process.stdin.on('end', () => resolve(buf));
    process.stdin.on('error', () => resolve(buf));
  });
}

async function main() {
  let hookEvent = '';
  try {
    const raw = await readStdin();
    const input = raw && raw.trim() ? JSON.parse(raw) : {};
    hookEvent = input.hookEventName || '';
    const conversationId = input.conversationId || '';
    const transcriptPath = input.transcriptPath || '';

    if (conversationId) {
      const dataDir = resolveDataDir();
      const state = loadState(dataDir);
      state.activeConversationId = conversationId;
      const conv = ensureConversationRecord(state, conversationId, transcriptPath);
      if (conv) {
        conv.updatedAt = Date.now();
        if (hookEvent === 'Stop') {
          syncAndAutoPinConversation(state, conv);
        }
      }
      saveState(dataDir, state);
    }
  } catch (err) {
    process.stderr.write(`[deep-study-panel hook] ${err?.message || err}\n`);
  }

  // Stop hook 输出合法 JSON（不传 "continue"，放行结束）；SessionStart 输出 {}
  if (hookEvent === 'Stop') {
    process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
  } else {
    process.stdout.write('{}\n');
  }
}

main();
