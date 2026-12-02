import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectOrcaContext } from './orca.mjs';
import { loadOverrides, makeTaskKey } from './overrides.mjs';
import { collectAntigravity } from './providers/antigravity.mjs';
import { collectClaude } from './providers/claude.mjs';
import { collectCodex } from './providers/codex.mjs';
import { collectGeneric } from './providers/generic.mjs';
import {
  STATUS_LABEL,
  STATUS_RANK,
  detectMacProcesses,
  formatRelSec,
  oneLine,
  readJsonEnvProc,
  toKstString
} from './utils.mjs';

const ORCA_PROV_META = {
  claude: { id: 'claude', name: 'Claude', short: 'Cld', color: '#D97757' },
  codex: { id: 'codex', name: 'Codex', short: 'Cdx', color: '#10A37F' },
  antigravity: { id: 'antigravity', name: 'Antigravity', short: 'Agy', color: '#4285F4' },
  orca: { id: 'orca', name: 'Orca', short: 'Orc', color: '#38BDF8' }
};

function isWeakTitle(title, nativeId) {
  const t = String(title || '').trim();
  if (!t || t === '(제목 없음)' || (nativeId && t === nativeId)) return true;
  if (/^Claude CLI ·/i.test(t)) return true;
  if (/^\[Orca:/i.test(t)) return true;
  if (/^You are working inside Orca\b/i.test(t)) return true;
  if (/^Follow Orca worker instructions\b/i.test(t)) return true;
  if (/^너는 Windows Orca에서 워크스페이스/i.test(t)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(t)) return true;
  return false;
}

function buildPetSpeech(overallState, counts, tasks) {
  const topTask = tasks[0];
  const projPrefix = topTask && topTask.projectName ? `[${oneLine(topTask.projectName, 18)}] ` : '';
  if (overallState === 'approval') {
    return `[승인 대기 ${counts.approval}건] ${projPrefix}${topTask.providerName}: ${oneLine(topTask.title, 28)}`;
  }
  if (overallState === 'error') {
    return `[오류 ${counts.error}건] ${projPrefix}${topTask.providerName}: ${oneLine(topTask.statusDetail || topTask.title, 28)}`;
  }
  if (overallState === 'running') {
    return `[작업 중 ${counts.running}건] ${projPrefix}${topTask.providerName}: ${oneLine(topTask.title, 28)}`;
  }
  if (overallState === 'paused') {
    return `[보류 ${counts.paused}건] ${projPrefix}${topTask.providerName}: ${oneLine(topTask.statusDetail || topTask.title, 28)}`;
  }
  if (overallState === 'done') {
    return `최근 작업 ${counts.done}건 완료 · 대기 중`;
  }
  return '현재 실행 중인 AI 작업 없음 · 휴식 중';
}

function buildCompactChipText(overallState, counts, providers) {
  let stateText = '휴식 중';
  if (overallState === 'approval') stateText = `승인 ${counts.approval}`;
  else if (overallState === 'error') stateText = `오류 ${counts.error}`;
  else if (overallState === 'running') stateText = `현재 작업 중 ${counts.running}개`;
  else if (overallState === 'paused') stateText = `보류 ${counts.paused}`;
  else if (overallState === 'done') stateText = `완료 ${counts.done}`;

  const qChips = [];
  for (const p of providers) {
    if (p.quota && p.quota.available && typeof p.quota.remainingPct === 'number') {
      qChips.push(`${p.shortName} ${p.quota.remainingPct}%`);
    } else if (p.id === 'antigravity' && p.quota && p.quota.primaryValueText && p.quota.primaryValueText !== '-') {
      qChips.push(`${p.shortName} ${p.quota.primaryValueText}`);
    }
  }
  return {
    stateText,
    quotaText: qChips.slice(0, 3).join(' · ')
  };
}

function enrichTasksWithOrca(tasks, providers, orcaCtx, nowMs) {
  const cutoff24h = nowMs - 24 * 3600 * 1000;
  const taskByNativeId = new Map();
  for (const t of tasks) {
    if (t && t.nativeId && !taskByNativeId.has(t.nativeId)) {
      taskByNativeId.set(t.nativeId, t);
    }
  }

  const resolveParentChain = (startParentId) => {
    let curId = startParentId;
    const visited = new Set();
    let firstParentTask = null;
    let firstParentOrcaSess = null;
    let firstParentTitle = '';

    for (let hop = 0; hop < 4 && curId && !visited.has(curId); hop++) {
      visited.add(curId);
      const pTask = taskByNativeId.get(curId) || null;
      const pOsess = orcaCtx.sessionByNativeId.get(curId) || null;
      if (!firstParentTask && pTask) firstParentTask = pTask;
      if (!firstParentOrcaSess && pOsess) firstParentOrcaSess = pOsess;
      if (!firstParentTitle) {
        if (pOsess && pOsess.title && pOsess.title !== 'Home') firstParentTitle = pOsess.title;
        else if (pTask && pTask.title && !isWeakTitle(pTask.title, pTask.nativeId)) firstParentTitle = pTask.title;
      }
      if (firstParentOrcaSess && firstParentOrcaSess.workspace) break;
      curId = (pTask && pTask.parentNativeId) || '';
    }
    return { parentTask: firstParentTask, parentOrcaSess: firstParentOrcaSess, parentTitle: firstParentTitle };
  };

  const matchedOrcaSessionIds = new Set();
  const matchedHookNativeIds = new Set();

  for (const t of tasks) {
    const osess = t.nativeId ? orcaCtx.sessionByNativeId.get(t.nativeId) || null : null;
    const hook = (t.nativeId && orcaCtx.hookByNativeId) ? orcaCtx.hookByNativeId.get(t.nativeId) || null : null;
    let { parentTask, parentOrcaSess, parentTitle } = resolveParentChain(t.parentNativeId);
    if (!parentTitle && t.parentTitle) parentTitle = t.parentTitle;

    // Fallback: Codex or helper spawned inside Claude temp scratchpad (<session-uuid>/scratchpad)
    if (!osess && !parentOrcaSess && t.cwdPath) {
      const mScratch = String(t.cwdPath).match(/[\\/]temp[\\/]claude[\\/][^\\/]+[\\/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[\\/]|$)/i);
      if (mScratch) {
        const scratchSid = mScratch[1];
        parentOrcaSess = orcaCtx.sessionByNativeId.get(scratchSid) || null;
        parentTask = taskByNativeId.get(scratchSid) || parentTask;
        if (!parentTitle) {
          parentTitle = (parentOrcaSess && parentOrcaSess.title) || (parentTask && parentTask.title) || '';
        }
      }
    }

    let workspace =
      (osess && osess.workspace)
      || (hook && hook.workspace)
      || (parentOrcaSess && parentOrcaSess.workspace)
      || (t.cwdPath ? orcaCtx.matchByPath(t.cwdPath) : null)
      || (parentTask && parentTask.cwdPath ? orcaCtx.matchByPath(parentTask.cwdPath) : null);

    if (osess && !osess.workspace && workspace) {
      osess.workspace = workspace;
    }

    if (osess) {
      matchedOrcaSessionIds.add(osess.orcaSessionId);
      t.orcaManaged = true;
      t.orcaSessionId = osess.orcaSessionId;
      t.orcaLive = Boolean(osess.isLive);

      if (workspace && workspace.isBot && (!osess.title || osess.title === 'Home' || isWeakTitle(t.title, t.nativeId))) {
        t.title = workspace.projectName;
      } else if (osess.title && osess.title !== 'Home' && isWeakTitle(t.title, t.nativeId)) {
        t.title = osess.title;
      } else if (osess.title && workspace && !t.title) {
        t.title = osess.title;
      }

      if (osess.model && (!t.model || t.model === '-' || t.model === 'Claude CLI' || t.model === 'Gemini (Antigravity)')) {
        t.model = osess.model;
      }

      if (osess.isLive && osess.isAwaitingPrompt && t.status !== 'error') {
        t.status = 'approval';
        t.statusLabel = STATUS_LABEL.approval;
        t.statusDetail = 'Orca 승인/입력 대기';
      } else if (osess.isLive && osess.isTurnOpen && (t.status === 'done' || t.status === 'paused')) {
        t.status = 'running';
        t.statusLabel = STATUS_LABEL.running;
        t.updatedMs = Math.max(t.updatedMs || 0, osess.lastActivityMs || 0);
        const rel = formatRelSec(Math.max(0, Math.floor((nowMs - t.updatedMs) / 1000)));
        t.statusDetail = `Orca 라이브 작업 중 (${rel})`;
      }

      if (
        osess.journalSummary
        && (!t.summary || t.summary === '-' || /^\[Orca: you are in your first run/i.test(t.summary) || (osess.isLive && (osess.lastActivityMs || 0) > (t.updatedMs || 0)))
      ) {
        t.summary = osess.journalSummary;
      }

      if (osess.orchestration) {
        t.isSubagent = true;
        t.orcaRunObjective = osess.orchestration.runObjective || '';
        if (!parentTitle) {
          const creatorSess = osess.orchestration.creatorOrcaSessionId
            ? orcaCtx.sessionByOrcaId.get(osess.orchestration.creatorOrcaSessionId)
            : null;
          parentTitle = (creatorSess && creatorSess.title) || osess.orchestration.runObjective || '';
        }
      }
    }

    if (hook) {
      matchedHookNativeIds.add(hook.nativeId);
      t.orcaManaged = true;
      const hookAgeSec = Math.max(0, Math.floor((nowMs - (hook.receivedAt || 0)) / 1000));
      if (hook.receivedAt >= (t.updatedMs || 0) - 5000 && hookAgeSec <= 900) {
        if (/^(working|running|in_progress|active)$/i.test(hook.state) && (t.status === 'done' || t.status === 'paused')) {
          t.status = 'running';
          t.statusLabel = STATUS_LABEL.running;
          t.updatedMs = Math.max(t.updatedMs || 0, hook.receivedAt);
          t.statusDetail = `Orca 터미널 작업 중 (${formatRelSec(hookAgeSec)})`;
          t.orcaLive = true;
        } else if (/^(waiting|approval|permission|prompt)$/i.test(hook.state) && t.status !== 'error') {
          t.status = 'approval';
          t.statusLabel = STATUS_LABEL.approval;
          t.statusDetail = 'Orca 승인/입력 대기';
          t.orcaLive = true;
        }
      }
    }

    if (workspace) {
      t.projectKey = workspace.projectKey;
      t.projectName = workspace.projectName;
      t.worktreeName = workspace.worktreeName || '';
      t.projectLabel = workspace.displayLabel;
      t.isOrcaProject = true;
      if (!t.orcaManaged && parentOrcaSess) t.orcaManaged = true;
      if (!t.cwd && workspace.folderPath) t.cwd = path.basename(workspace.folderPath);
    } else if (t.cwd) {
      t.projectKey = `dir:${String(t.cwd).toLowerCase()}`;
      t.projectName = t.cwd;
      t.worktreeName = '';
      t.projectLabel = t.cwd;
      t.isOrcaProject = false;
    } else {
      t.projectKey = '';
      t.projectName = '';
      t.worktreeName = '';
      t.projectLabel = '';
      t.isOrcaProject = false;
    }

    t.parentTitle = parentTitle || '';
    t.orcaManaged = Boolean(t.orcaManaged);
    t.orcaLive = Boolean(t.orcaLive);
  }

  // Emit Orca-only live/recent sessions not represented by native provider logs
  for (const osess of orcaCtx.sessions) {
    if (matchedOrcaSessionIds.has(osess.orcaSessionId)) continue;
    if (!osess.isLive && !osess.primaryNativeId && !osess.lastTurnState) continue;
    if (!osess.isLive && (osess.lastActivityMs || 0) < cutoff24h) continue;

    const pMeta = ORCA_PROV_META[osess.provider] || ORCA_PROV_META.orca;
    const ws = osess.workspace;
    const updatedMs = osess.lastActivityMs || nowMs;
    const idleSec = Math.max(0, Math.floor((nowMs - updatedMs) / 1000));

    let status = 'done';
    let statusDetail = '완료';
    if (osess.isLive && osess.isAwaitingPrompt) {
      status = 'approval';
      statusDetail = 'Orca 승인/입력 대기';
    } else if (osess.lastTurnOutcome && /err|fail/i.test(osess.lastTurnOutcome)) {
      status = 'error';
      statusDetail = '세션 오류';
    } else if (osess.isLive && osess.isTurnOpen) {
      status = 'running';
      statusDetail = `Orca 라이브 작업 중 (${formatRelSec(idleSec)})`;
    } else if (osess.isLive && osess.lastTurnState === 'settled') {
      status = 'done';
      statusDetail = '완료 · 탭 열림';
    } else if (osess.isLive) {
      status = 'paused';
      statusDetail = `Orca 세션 대기 (${formatRelSec(idleSec)})`;
    }

    let parentTitle = '';
    if (osess.orchestration) {
      const creatorSess = osess.orchestration.creatorOrcaSessionId
        ? orcaCtx.sessionByOrcaId.get(osess.orchestration.creatorOrcaSessionId)
        : null;
      parentTitle = (creatorSess && creatorSess.title) || osess.orchestration.runObjective || '';
    }

    const title = (ws && ws.isBot && (!osess.title || osess.title === 'Home'))
      ? ws.projectName
      : (osess.title || (ws ? ws.displayLabel : `Orca 세션 · ${osess.orcaSessionId.slice(0, 8)}`));

    tasks.push({
      id: `orca:${osess.orcaSessionId}`,
      shortId: osess.orcaSessionId.slice(0, 8),
      providerId: pMeta.id,
      providerName: pMeta.name,
      providerShort: pMeta.short,
      providerColor: pMeta.color,
      title: oneLine(title, 60),
      isSubagent: Boolean(osess.orchestration),
      parentTitle,
      status,
      statusLabel: STATUS_LABEL[status],
      statusDetail,
      summary: osess.journalSummary || osess.lastTurnPrompt || (ws ? `${ws.displayLabel} 세션` : '-'),
      model: osess.model || pMeta.name,
      cwd: ws && ws.folderPath ? path.basename(ws.folderPath) : '',
      updatedMs,
      orcaManaged: true,
      orcaLive: Boolean(osess.isLive),
      orcaSessionId: osess.orcaSessionId,
      projectKey: ws ? ws.projectKey : '',
      projectName: ws ? ws.projectName : '',
      worktreeName: ws ? (ws.worktreeName || '') : '',
      projectLabel: ws ? ws.displayLabel : '',
      isOrcaProject: Boolean(ws)
    });
  }

  // Emit unmatched active Orca terminal-pane hook entries (working/approval within last 15m)
  const hookCutoff = nowMs - 15 * 60 * 1000;
  for (const hook of (Array.isArray(orcaCtx.hooks) ? orcaCtx.hooks : [])) {
    if (matchedHookNativeIds.has(hook.nativeId)) continue;
    if ((hook.receivedAt || 0) < hookCutoff) continue;
    const isWorking = /^(working|running|in_progress|active)$/i.test(hook.state);
    const isWait = /^(waiting|approval|permission|prompt)$/i.test(hook.state);
    if (!isWorking && !isWait) continue;

    const pMeta = ORCA_PROV_META[hook.provider] || ORCA_PROV_META.orca;
    const ws = hook.workspace;
    const hookAgeSec = Math.max(0, Math.floor((nowMs - hook.receivedAt) / 1000));
    const status = isWait ? 'approval' : 'running';
    const statusDetail = isWait ? 'Orca 승인/입력 대기' : `Orca 터미널 작업 중 (${formatRelSec(hookAgeSec)})`;

    tasks.push({
      id: `hook:${hook.nativeId}`,
      shortId: hook.nativeId.slice(0, 8),
      providerId: pMeta.id,
      providerName: pMeta.name,
      providerShort: pMeta.short,
      providerColor: pMeta.color,
      title: oneLine(hook.prompt || (ws ? ws.displayLabel : `${pMeta.name} 터미널 작업`), 60),
      isSubagent: false,
      parentTitle: '',
      status,
      statusLabel: STATUS_LABEL[status],
      statusDetail,
      summary: hook.toolName ? `도구 호출(${hook.toolName})` : (hook.lastMessage || hook.prompt || '-'),
      model: hook.model || pMeta.name,
      cwd: hook.cwd ? path.basename(hook.cwd) : (ws && ws.folderPath ? path.basename(ws.folderPath) : ''),
      updatedMs: hook.receivedAt,
      orcaManaged: true,
      orcaLive: true,
      orcaSessionId: '',
      projectKey: ws ? ws.projectKey : '',
      projectName: ws ? ws.projectName : '',
      worktreeName: ws ? (ws.worktreeName || '') : '',
      projectLabel: ws ? ws.displayLabel : '',
      isOrcaProject: Boolean(ws)
    });
  }

  // Reflect Orca-hosted live provider processes on the 3 quota provider cards
  const liveByProvider = new Map();
  for (const osess of orcaCtx.sessions) {
    if (!osess.isLive || !osess.provider) continue;
    liveByProvider.set(osess.provider, (liveByProvider.get(osess.provider) || 0) + 1);
  }
  for (const p of providers) {
    const n = liveByProvider.get(p.id) || 0;
    if (n <= 0) continue;
    p.processState = 'running';
    const detail = String(p.processDetail || '');
    if (!detail.includes('Orca')) {
      if (detail === '중지됨' || detail === 'VM 서비스 대기 중' || !detail) {
        p.processDetail = `실행 중 (Orca ${n})`;
      } else if (detail.startsWith('실행 중 (') && detail.endsWith(')')) {
        p.processDetail = `${detail.slice(0, -1)}, Orca ${n})`;
      } else {
        p.processDetail = `${detail} (Orca ${n})`;
      }
    }
  }
}

function buildProjectsSummary(normalizedTasks) {
  const map = new Map();
  for (const t of normalizedTasks) {
    if (!t.projectKey) continue;
    if (!map.has(t.projectKey)) {
      map.set(t.projectKey, {
        key: t.projectKey,
        name: t.projectName || t.projectLabel,
        isOrca: Boolean(t.isOrcaProject),
        isBot: Boolean(t.projectName && t.projectName.startsWith('Orca 봇')),
        totalCount: 0,
        activeCount: 0,
        alertCount: 0,
        runningCount: 0,
        subagentCount: 0,
        providersSet: new Set(),
        latestMs: 0
      });
    }
    const g = map.get(t.projectKey);
    g.totalCount++;
    if (t.status === 'running') g.runningCount++;
    if (t.status === 'running' || t.status === 'paused' || t.status === 'approval' || t.status === 'error') {
      g.activeCount++;
    }
    if (t.status === 'approval' || t.status === 'error') g.alertCount++;
    if (t.isSubagent) g.subagentCount++;
    if (t.providerName) g.providersSet.add(t.providerName);
    if ((t.updatedMs || 0) > g.latestMs) g.latestMs = t.updatedMs || 0;
  }

  const list = [...map.values()].map(g => ({
    key: g.key,
    name: g.name,
    isOrca: g.isOrca,
    isBot: g.isBot,
    totalCount: g.totalCount,
    activeCount: g.activeCount,
    alertCount: g.alertCount,
    runningCount: g.runningCount,
    subagentCount: g.subagentCount,
    providers: [...g.providersSet],
    latestMs: g.latestMs
  }));

  list.sort((a, b) => {
    const alertDiff = Number(b.alertCount > 0) - Number(a.alertCount > 0);
    if (alertDiff !== 0) return alertDiff;
    const runDiff = Number(b.runningCount > 0) - Number(a.runningCount > 0);
    if (runDiff !== 0) return runDiff;
    const actDiff = Number(b.activeCount > 0) - Number(a.activeCount > 0);
    if (actDiff !== 0) return actDiff;
    const orcaDiff = Number(b.isOrca) - Number(a.isOrca);
    if (orcaDiff !== 0) return orcaDiff;
    return b.latestMs - a.latestMs;
  });

  return list;
}

export function collectAllStatus() {
  const nowMs = Date.now();
  const proc = readJsonEnvProc() || (process.platform === 'darwin' ? detectMacProcesses() : null);

  const providers = [];
  const tasks = [];
  const adapterErrors = [];

  let orcaCtx = {
    available: false,
    running: false,
    processCount: 0,
    liveSessionCount: 0,
    openTurnCount: 0,
    workspaceCount: 0,
    sessions: [],
    sessionByOrcaId: new Map(),
    sessionByNativeId: new Map(),
    matchByPath: () => null,
    extraHomes: { claude: [], codex: [], antigravity: [] }
  };
  try {
    orcaCtx = collectOrcaContext(nowMs, proc);
  } catch (err) {
    adapterErrors.push(`orca: ${err.message}`);
  }

  const adapters = [
    ['codex', () => collectCodex(nowMs, proc, orcaCtx)],
    ['claude', () => collectClaude(nowMs, proc, orcaCtx)],
    ['antigravity', () => collectAntigravity(nowMs, proc, orcaCtx)],
    ['generic', () => collectGeneric(nowMs, proc)]
  ];

  for (const [name, fn] of adapters) {
    try {
      const res = fn();
      if (res.provider) providers.push(res.provider);
      if (Array.isArray(res.providers)) providers.push(...res.providers);
      if (Array.isArray(res.tasks)) tasks.push(...res.tasks);
    } catch (err) {
      adapterErrors.push(`${name}: ${err.message}`);
    }
  }

  try {
    if (orcaCtx.available) {
      enrichTasksWithOrca(tasks, providers, orcaCtx, nowMs);
    }
  } catch (err) {
    adapterErrors.push(`orca-enrich: ${err.message}`);
  }

  let overridesMap = {};
  try {
    overridesMap = loadOverrides(nowMs).overrides || {};
  } catch (err) {
    adapterErrors.push(`overrides: ${err.message}`);
  }

  // Add relative updated text, apply user overrides, strip internal paths, and sort by urgency then recency
  const normalizedTasks = tasks.map(t => {
    const clean = { ...t };
    delete clean.cwdPath;
    delete clean.nativeId;
    delete clean.parentNativeId;
    clean.taskKey = makeTaskKey(clean.providerId, clean.id);
    clean.detailText = clean.detailText || clean.summary || '';
    clean.rawStatus = clean.status;
    clean.rawStatusLabel = clean.statusLabel;
    clean.rawStatusDetail = clean.statusDetail;
    clean.userOverride = null;

    const ov = overridesMap[clean.taskKey];
    if (ov && Number(clean.updatedMs || 0) <= Number(ov.baseUpdatedMs || 0) + 3000) {
      if (ov.action === 'done') {
        clean.status = 'done';
        clean.statusLabel = STATUS_LABEL.done;
        clean.statusDetail = `사용자 완료 처리 (원래: ${clean.rawStatusLabel})`;
        clean.userOverride = {
          action: 'done',
          handledAtMs: Number(ov.handledAtMs || 0),
          baseStatus: ov.baseStatus || clean.rawStatus
        };
      } else if (ov.action === 'keep_error') {
        clean.status = 'error';
        clean.statusLabel = STATUS_LABEL.error;
        clean.statusDetail = `오류 잔류 (확인됨 · ${clean.rawStatusDetail || clean.rawStatusLabel})`;
        clean.userOverride = {
          action: 'keep_error',
          handledAtMs: Number(ov.handledAtMs || 0),
          baseStatus: ov.baseStatus || clean.rawStatus
        };
      }
    }

    clean.updatedAtKst = toKstString(clean.updatedMs);
    clean.updatedRel = clean.updatedMs ? formatRelSec(Math.max(0, Math.floor((nowMs - clean.updatedMs) / 1000))) : '-';
    return clean;
  });

  normalizedTasks.sort((a, b) => {
    const rankDiff = (STATUS_RANK[b.status] || 0) - (STATUS_RANK[a.status] || 0);
    if (rankDiff !== 0) return rankDiff;
    return (b.updatedMs || 0) - (a.updatedMs || 0);
  });

  const projects = buildProjectsSummary(normalizedTasks);

  const counts = {
    approval: 0,
    error: 0,
    running: 0,
    paused: 0,
    done: 0,
    total: normalizedTasks.length
  };
  for (const t of normalizedTasks) {
    if (Object.prototype.hasOwnProperty.call(counts, t.status)) {
      counts[t.status]++;
    }
  }

  let overallState = 'idle';
  if (counts.approval > 0) overallState = 'approval';
  else if (counts.error > 0) overallState = 'error';
  else if (counts.running > 0) overallState = 'running';
  else if (counts.paused > 0) overallState = 'paused';
  else if (counts.done > 0) {
    // Show happy 'done' expression if a task naturally finished in the last 10 minutes, otherwise calm 'idle'
    const recentDone = normalizedTasks.find(
      t => t.status === 'done'
        && !(t.userOverride && t.userOverride.action === 'done')
        && (nowMs - (t.updatedMs || 0)) <= 10 * 60 * 1000
    );
    overallState = recentDone ? 'done' : 'idle';
  }

  // Emit alert entries for approval / error tasks updated within the last 60 minutes (skip user-acknowledged keep_error)
  const alertCutoff = nowMs - 60 * 60 * 1000;
  const alerts = [];
  for (const t of normalizedTasks) {
    if (t.userOverride && t.userOverride.action === 'keep_error') continue;
    if ((t.status === 'approval' || t.status === 'error') && (t.updatedMs || 0) >= alertCutoff) {
      const projLabel = t.projectName ? `[${t.projectName}] ` : '';
      alerts.push({
        alertKey: `${t.providerId}:${t.id}:${t.status}`,
        severity: t.status,
        providerName: t.providerName,
        title: t.title,
        message: `${projLabel}${t.providerName} — ${t.statusDetail || t.statusLabel}: ${oneLine(t.title, 48)}`
      });
    }
  }

  const compact = buildCompactChipText(overallState, counts, providers);

  return {
    generatedAtMs: nowMs,
    generatedAtKst: toKstString(nowMs),
    overallState,
    counts,
    petSpeech: buildPetSpeech(overallState, counts, normalizedTasks),
    compactStateText: compact.stateText,
    compactQuotaText: compact.quotaText,
    orca: {
      available: Boolean(orcaCtx.available),
      running: Boolean(orcaCtx.running),
      processCount: Number(orcaCtx.processCount || 0),
      liveSessionCount: Number(orcaCtx.liveSessionCount || 0),
      openTurnCount: Number(orcaCtx.openTurnCount || 0),
      workspaceCount: Number(orcaCtx.workspaceCount || 0)
    },
    projects,
    providers,
    tasks: normalizedTasks,
    alerts,
    adapterErrors
  };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const snapshot = collectAllStatus();
  process.stdout.write(JSON.stringify(snapshot) + '\n');
}
