import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  STATUS_LABEL,
  formatRelSec,
  formatRemainingUntil,
  formatTokens,
  kstTodayKey,
  nextKstMidnightMs,
  oneLine,
  openReadOnlyDb,
  parseIsoMs,
  readTailUtf8,
  stripLongPrefix,
  toKstDate
} from '../utils.mjs';

const GEMINI_HOME = path.join(os.homedir(), '.gemini');

function getAntigravityRoots(orcaCtx) {
  const candidates = [
    path.join(GEMINI_HOME, 'antigravity'),
    path.join(GEMINI_HOME, 'antigravity-cli')
  ];
  const extras = orcaCtx && orcaCtx.extraHomes && Array.isArray(orcaCtx.extraHomes.antigravity)
    ? orcaCtx.extraHomes.antigravity
    : [];
  for (const h of extras) {
    if (!h) continue;
    candidates.push(path.join(h, 'antigravity'), path.join(h, 'antigravity-cli'), h);
  }

  const seen = new Set();
  const out = [];
  for (const dir of candidates) {
    try {
      const norm = path.resolve(stripLongPrefix(dir));
      const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
      if (seen.has(key)) continue;
      seen.add(key);
      if (fs.existsSync(norm)) out.push(norm);
    } catch {
      // Ignore
    }
  }
  return out;
}

function pickBestTranscriptPath(convId, agRoots) {
  let bestPath = '';
  let bestMtime = -1;
  let bestSize = -1;
  for (const root of agRoots) {
    const tp = path.join(root, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      const st = fs.statSync(tp);
      if (st.mtimeMs > bestMtime || (st.mtimeMs === bestMtime && st.size > bestSize)) {
        bestMtime = st.mtimeMs;
        bestSize = st.size;
        bestPath = tp;
      }
    } catch {
      // Ignore
    }
  }
  return bestPath;
}

function inspectTranscriptTail(convId, todayKey, agRoots) {
  const tp = pickBestTranscriptPath(convId, agRoots);
  const tail = readTailUtf8(tp, 131072);
  if (!tail.exists) {
    return {
      exists: false,
      lastStatus: '',
      lastType: '',
      lastModel: '',
      lastToolName: '',
      needsApproval: false,
      summary: '',
      todayTokens: 0,
      lastTsMs: 0
    };
  }

  const lines = tail.text.split(/\r?\n/).filter(Boolean);
  if (tail.truncated && lines.length > 1) lines.shift();

  let lastStatus = '';
  let lastType = '';
  let lastModel = '';
  let lastToolName = '';
  let needsApproval = false;
  let summary = '';
  let todayTokens = 0;
  let lastTsMs = 0;
  let sawUserAfterPlanner = false;

  for (let i = lines.length - 1; i >= 0; i--) {
    let o;
    try {
      o = JSON.parse(lines[i]);
    } catch {
      continue;
    }

    const tsMs = parseIsoMs(o.created_at);
    if (tsMs && tsMs > lastTsMs) lastTsMs = tsMs;

    if (tsMs && toKstDate(tsMs).toISOString().slice(0, 10) === todayKey) {
      const inp = Number(o.input_tokens || 0);
      const out = Number(o.output_tokens || 0);
      if (inp > 0 || out > 0) todayTokens += inp + out;
    }

    if (!lastModel && o.model) lastModel = String(o.model);
    if (!lastType && o.type) lastType = String(o.type);
    if (!lastStatus && o.status) lastStatus = String(o.status);

    if (o.type === 'USER_INPUT' && !summary) {
      sawUserAfterPlanner = true;
    }

    if (!summary) {
      if (o.type === 'PLANNER_RESPONSE') {
        const calls = Array.isArray(o.tool_calls) ? o.tool_calls : [];
        if (calls.length > 0) {
          const lastCall = calls[calls.length - 1];
          const toolName = String(lastCall.name || lastCall.tool_name || 'tool');
          lastToolName = toolName;
          const args = lastCall.arguments || lastCall.args || {};
          const reqFeedback = args && (args.RequestFeedback === true || args.requestFeedback === true);
          if (!sawUserAfterPlanner && (toolName === 'ask_question' || toolName === 'enter_plan_mode' || reqFeedback)) {
            needsApproval = true;
          }
          summary = `도구 실행(${toolName})`;
        } else if (o.content) {
          summary = `응답: ${oneLine(o.content, 82)}`;
        } else if (o.thinking) {
          summary = `추론: ${oneLine(o.thinking, 82)}`;
        }
      } else if (o.type === 'USER_INPUT') {
        summary = `사용자 입력: ${oneLine(o.content || '', 80)}`;
      } else if (o.type === 'GENERIC' && o.content && !/^(Created At:|Completed At:|Command exited|Showing lines|The tool's output)/i.test(String(o.content).trim())) {
        summary = oneLine(o.content, 82);
      }
    }
  }

  return {
    exists: true,
    lastStatus,
    lastType,
    lastModel,
    lastToolName,
    needsApproval,
    summary,
    todayTokens,
    lastTsMs: lastTsMs || tail.mtimeMs
  };
}

function decodeWorkspacePath(workspaceUris) {
  try {
    const arr = JSON.parse(workspaceUris || '[]');
    if (Array.isArray(arr) && arr.length > 0) {
      let raw = decodeURIComponent(String(arr[0] || '').trim());
      if (/^file:\/\/\/[a-zA-Z]:/.test(raw)) {
        raw = raw.slice(8);
      } else if (/^file:\/\//i.test(raw)) {
        raw = raw.replace(/^file:\/\//i, '');
      }
      const clean = stripLongPrefix(raw);
      return {
        cwdPath: clean,
        cwdName: clean ? path.basename(clean) : ''
      };
    }
  } catch {
    // Ignore
  }
  return { cwdPath: '', cwdName: '' };
}

function mergeConversationRow(prev, next) {
  if (!prev) return { ...next, modMs: parseIsoMs(next.last_modified_time) };
  const prevMs = prev.modMs || parseIsoMs(prev.last_modified_time);
  const nextMs = parseIsoMs(next.last_modified_time);
  const nextIsNewer = nextMs >= prevMs;

  const prevRunning = String(prev.status || '') === 'CASCADE_RUN_STATUS_RUNNING' || Number(prev.not_fully_idle || 0) === 1;
  const nextRunning = String(next.status || '') === 'CASCADE_RUN_STATUS_RUNNING' || Number(next.not_fully_idle || 0) === 1;

  let chosenStatus = nextIsNewer ? next.status : prev.status;
  let chosenNotFullyIdle = nextIsNewer ? Number(next.not_fully_idle || 0) : Number(prev.not_fully_idle || 0);
  let chosenKilled = nextIsNewer ? Number(next.killed || 0) : Number(prev.killed || 0);

  // Prefer live RUNNING state when timestamps are close (e.g. antigravity-cli vs antigravity)
  if (nextRunning && !prevRunning && nextMs >= prevMs - 30000) {
    chosenStatus = next.status;
    chosenNotFullyIdle = Number(next.not_fully_idle || 0);
  } else if (prevRunning && !nextRunning && prevMs >= nextMs - 30000) {
    chosenStatus = prev.status;
    chosenNotFullyIdle = Number(prev.not_fully_idle || 0);
  }

  return {
    conversation_id: prev.conversation_id || next.conversation_id,
    title: (nextIsNewer ? (next.title || prev.title) : (prev.title || next.title)) || '',
    preview: (nextIsNewer ? (next.preview || prev.preview) : (prev.preview || next.preview)) || '',
    step_count: Math.max(Number(prev.step_count || 0), Number(next.step_count || 0)),
    last_modified_time: nextMs >= prevMs ? next.last_modified_time : prev.last_modified_time,
    modMs: Math.max(prevMs, nextMs),
    status: chosenStatus,
    not_fully_idle: chosenNotFullyIdle,
    killed: chosenKilled,
    parent_conversation_id: next.parent_conversation_id || prev.parent_conversation_id || '',
    workspace_uris: next.workspace_uris || prev.workspace_uris || ''
  };
}

export function collectAntigravity(nowMs, proc, orcaCtx = null) {
  const cutoff24h = nowMs - 24 * 3600 * 1000;
  const todayKey = kstTodayKey(nowMs);
  const agRoots = getAntigravityRoots(orcaCtx);

  const agCount = proc ? Number(proc.antigravityCount || 0) : 0;
  const agyCliPids = proc && Array.isArray(proc.agyCliPids) ? proc.agyCliPids : [];
  const lsCount = proc ? Number(proc.languageServerCount || 0) : 0;
  const isRunning = agCount > 0 || agyCliPids.length > 0 || lsCount > 0;

  const procParts = [];
  if (agCount > 0) procParts.push(`앱 ${agCount}`);
  if (lsCount > 0) procParts.push('언어서버');
  if (agyCliPids.length > 0) procParts.push(`CLI ${agyCliPids.length}`);

  const tasks = [];
  let totalTodayTokens = 0;
  let activeModel = '';

  const mergedById = new Map();
  for (const root of agRoots) {
    const db = openReadOnlyDb(path.join(root, 'conversation_summaries.db'));
    if (!db) continue;
    try {
      const rows = db.prepare(`
        SELECT conversation_id, title, preview, step_count, last_modified_time, status, not_fully_idle, killed, parent_conversation_id, workspace_uris
        FROM conversation_summaries
        ORDER BY last_modified_time DESC
        LIMIT 30
      `).all();
      for (const r of rows) {
        if (!r || !r.conversation_id) continue;
        mergedById.set(r.conversation_id, mergeConversationRow(mergedById.get(r.conversation_id), r));
      }
    } catch {
      // Ignore transient DB errors
    } finally {
      db.close();
    }
  }

  const convTitleById = new Map();
  for (const r of mergedById.values()) {
    const t = oneLine(r.title || r.preview || '', 54);
    if (t) convTitleById.set(r.conversation_id, t);
  }

  const sortedRows = [...mergedById.values()]
    .sort((a, b) => (b.modMs || 0) - (a.modMs || 0))
    .slice(0, 30);

  for (const r of sortedRows) {
    const modMs = r.modMs || parseIsoMs(r.last_modified_time);
    const tail = inspectTranscriptTail(r.conversation_id, todayKey, agRoots);
    totalTodayTokens += tail.todayTokens;
    if (!activeModel && tail.lastModel) activeModel = tail.lastModel;

    const updatedMs = Math.max(modMs, tail.lastTsMs || 0);
    if (updatedMs < cutoff24h && String(r.status || '') === 'CASCADE_RUN_STATUS_IDLE') continue;

    const idleSec = Math.max(0, Math.floor((nowMs - updatedMs) / 1000));
    const rawStatus = String(r.status || '');
    const notFullyIdle = Number(r.not_fully_idle || 0) === 1;
    const killed = Number(r.killed || 0) === 1;
    const stepCount = Number(r.step_count || 0);

    let status = 'done';
    let statusDetail = '';

    if (killed || /ERROR|FAILED/i.test(rawStatus) || tail.lastStatus === 'ERROR') {
      status = 'error';
      statusDetail = killed ? '강제 종료/오류' : '실행 오류';
    } else if (/WAITING/i.test(rawStatus) || ((rawStatus === 'CASCADE_RUN_STATUS_RUNNING' || notFullyIdle) && tail.needsApproval)) {
      status = 'approval';
      statusDetail = tail.lastToolName ? `승인/입력 대기 (${tail.lastToolName})` : '승인/입력 대기';
    } else if (/PAUSE|CANCEL/i.test(rawStatus)) {
      status = 'paused';
      statusDetail = `보류 (${formatRelSec(idleSec)})`;
    } else if (rawStatus === 'CASCADE_RUN_STATUS_RUNNING' || tail.lastStatus === 'RUNNING') {
      if (idleSec > 300) {
        status = 'paused';
        statusDetail = `응답 지연/보류 (${formatRelSec(idleSec)})`;
      } else {
        status = 'running';
        statusDetail = `작업 중 · ${stepCount}단계 (${formatRelSec(idleSec)})`;
      }
    } else if (notFullyIdle) {
      status = idleSec <= 300 ? 'running' : 'paused';
      statusDetail = idleSec <= 300 ? `마무리 중 (${formatRelSec(idleSec)})` : `유휴/보류 (${formatRelSec(idleSec)})`;
    } else {
      status = 'done';
      statusDetail = `완료 · ${stepCount}단계`;
    }

    const title = oneLine(r.title || r.preview || r.conversation_id.slice(0, 8), 54);
    const ws = decodeWorkspacePath(r.workspace_uris);
    const parentNativeId = String(r.parent_conversation_id || '');

    tasks.push({
      id: r.conversation_id,
      shortId: r.conversation_id.slice(0, 8),
      nativeId: r.conversation_id,
      parentNativeId,
      parentTitle: parentNativeId ? (convTitleById.get(parentNativeId) || '') : '',
      providerId: 'antigravity',
      providerName: 'Antigravity',
      providerShort: 'Agy',
      providerColor: '#4285F4',
      title,
      isSubagent: Boolean(parentNativeId),
      status,
      statusLabel: STATUS_LABEL[status],
      statusDetail,
      summary: tail.summary || oneLine(r.preview || '-', 82),
      model: tail.lastModel || 'Gemini (Antigravity)',
      cwdPath: ws.cwdPath,
      cwd: ws.cwdName,
      updatedMs
    });
  }

  const midnightMs = nextKstMidnightMs(nowMs);
  const quota = {
    available: false,
    remainingPct: null,
    usedPct: null,
    primaryLabel: '오늘 누적 토큰',
    primaryValueText: totalTodayTokens > 0 ? formatTokens(totalTodayTokens) : '-',
    secondaryText: activeModel ? oneLine(activeModel, 22) : '',
    resetText: `자정 토큰 집계 초기화 (${formatRemainingUntil(midnightMs, nowMs)})`,
    resetDetail: 'Antigravity는 로컬에 서버 잔여%·쿼터 리셋 시각을 저장하지 않음 · 일일 토큰 집계는 자정 초기화',
    planType: '',
    limitReached: false,
    updatedMs: nowMs
  };

  return {
    provider: {
      id: 'antigravity',
      name: 'Antigravity',
      shortName: 'Agy',
      color: '#4285F4',
      processState: isRunning ? 'running' : 'stopped',
      processDetail: isRunning ? `실행 중 (${procParts.join(', ')})` : '중지됨',
      quota,
      note: ''
    },
    tasks
  };
}
