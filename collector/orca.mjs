import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isPidAlive,
  normalizeFsPath,
  oneLine,
  openReadOnlyDb,
  readJsonSafe,
  stripLongPrefix
} from './utils.mjs';

export { isPidAlive };

const HOME_DIR = os.homedir();
const HOME_NORM = normalizeFsPath(HOME_DIR);
const APPROVAL_TOOL_RE = /AskUserQuestion|ExitPlanMode|ask_question|enter_plan_mode|exit_plan_mode|request_user_input|approval|permission/i;

export function findOrcaDataDir() {
  const candidates = [];
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(HOME_DIR, 'AppData', 'Roaming');
    candidates.push(path.join(appData, 'orca'));
  } else if (process.platform === 'darwin') {
    candidates.push(
      path.join(HOME_DIR, 'Library', 'Application Support', 'orca'),
      path.join(HOME_DIR, 'Library', 'Application Support', 'Orca')
    );
  } else {
    const xdg = process.env.XDG_CONFIG_HOME || path.join(HOME_DIR, '.config');
    candidates.push(path.join(xdg, 'orca'));
  }

  for (const dir of candidates) {
    try {
      if (dir && fs.existsSync(dir)) return dir;
    } catch {
      // Ignore
    }
  }
  return null;
}

function safeJsonParse(str, fallback = null) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function findProfileStateDb(orcaDir) {
  const idx = readJsonSafe(path.join(orcaDir, 'orca-profile-index.json'));
  const profilesDir = path.join(orcaDir, 'profiles');
  const candidates = [];
  if (idx && idx.activeProfileId) {
    candidates.push(path.join(profilesDir, String(idx.activeProfileId), 'profile-state.db'));
  }
  candidates.push(path.join(profilesDir, 'local-default', 'profile-state.db'));
  try {
    if (fs.existsSync(profilesDir)) {
      for (const ent of fs.readdirSync(profilesDir, { withFileTypes: true })) {
        if (ent.isDirectory()) {
          candidates.push(path.join(profilesDir, ent.name, 'profile-state.db'));
        }
      }
    }
  } catch {
    // Ignore
  }
  for (const fp of candidates) {
    try {
      if (fs.existsSync(fp)) return fp;
    } catch {
      // Ignore
    }
  }
  return null;
}

function summarizeJournalItem(item) {
  if (!item || !item.payload_json) return '';
  const parsed = safeJsonParse(item.payload_json);
  const body = parsed && parsed.body ? parsed.body : null;
  if (!body) return '';

  if (body.kind === 'tool-call') {
    const toolName = body.name || 'tool';
    const isRunning = item.lifecycle_state === 'running';
    return isRunning ? `도구 실행 중(${toolName})` : `도구 호출(${toolName})`;
  }
  if (body.kind === 'status' && body.text) {
    return oneLine(body.text, 82);
  }
  if (body.kind === 'message' && Array.isArray(body.blocks)) {
    const texts = body.blocks
      .map(b => (b && typeof b.text === 'string' ? b.text : ''))
      .filter(Boolean);
    if (texts.length > 0) {
      const joined = oneLine(texts.join(' '), 82);
      if (body.role === 'reasoning') return `추론: ${joined}`;
      if (body.role === 'user') return `사용자 입력: ${joined}`;
      return `응답: ${joined}`;
    }
  }
  return '';
}

function emptyOrcaContext() {
  return {
    available: false,
    running: false,
    processCount: 0,
    liveSessionCount: 0,
    openTurnCount: 0,
    workspaceCount: 0,
    orcaDir: null,
    sessions: [],
    sessionByOrcaId: new Map(),
    sessionByNativeId: new Map(),
    hooks: [],
    hookByNativeId: new Map(),
    workspaceById: new Map(),
    matchByPath: () => null,
    resolveWorkspaceById: () => null,
    orchestrationBySessionId: new Map(),
    extraHomes: { claude: [], codex: [], antigravity: [] }
  };
}

export function collectOrcaContext(nowMs, proc) {
  const orcaDir = findOrcaDataDir();
  if (!orcaDir) return emptyOrcaContext();

  const cutoff24h = nowMs - 24 * 3600 * 1000;
  const orcaProcCount = proc ? Number(proc.orcaCount || 0) : 0;
  const lock = readJsonSafe(path.join(orcaDir, 'orcad.lock'));
  const lockAlive = Boolean(lock && Number(lock.pid) > 0 && isPidAlive(Number(lock.pid)));

  const extraClaudeHomes = new Set();
  const extraCodexHomes = new Set();
  const extraAgHomes = new Set();

  // 1. Profile state DB: projects, folderWorkspaces, repos, worktreeMeta, unifiedTabs
  const groupById = new Map();
  const projectById = new Map();
  const repoById = new Map();
  const projectByRepoId = new Map();
  const folderWorkspaces = [];
  const worktreeMetaMap = new Map();
  const tabBySessionId = new Map();

  const profileDbPath = findProfileStateDb(orcaDir);
  const dbProf = openReadOnlyDb(profileDbPath);
  if (dbProf) {
    try {
      const docs = dbProf.prepare(
        `SELECT domain, payload FROM profile_state_documents WHERE domain IN ('projectGroups', 'folderWorkspaces', 'repos', 'projects', 'worktreeMeta')`
      ).all();
      for (const row of docs) {
        const val = safeJsonParse(row.payload);
        if (!val) continue;
        if (row.domain === 'projectGroups' && Array.isArray(val)) {
          for (const g of val) if (g && g.id) groupById.set(g.id, g);
        } else if (row.domain === 'projects' && Array.isArray(val)) {
          for (const p of val) {
            if (!p || !p.id) continue;
            projectById.set(p.id, p);
            for (const rid of Array.isArray(p.sourceRepoIds) ? p.sourceRepoIds : []) {
              if (!projectByRepoId.has(rid)) projectByRepoId.set(rid, p);
            }
          }
        } else if (row.domain === 'repos' && Array.isArray(val)) {
          for (const r of val) if (r && r.id) repoById.set(r.id, r);
        } else if (row.domain === 'folderWorkspaces' && Array.isArray(val)) {
          folderWorkspaces.push(...val.filter(Boolean));
        } else if (row.domain === 'worktreeMeta' && typeof val === 'object') {
          for (const [wtId, meta] of Object.entries(val)) {
            if (wtId && meta && typeof meta === 'object') worktreeMetaMap.set(wtId, meta);
          }
        }
      }

      // worktreeMeta parts often hold newly created worktrees before consolidation
      const wtParts = dbProf.prepare(
        `SELECT part_key, payload FROM profile_state_document_parts WHERE domain = 'worktreeMeta'`
      ).all();
      for (const row of wtParts) {
        const keyArr = safeJsonParse(row.part_key);
        const wtId = Array.isArray(keyArr) ? keyArr[0] : null;
        const meta = safeJsonParse(row.payload);
        if (wtId && meta && typeof meta === 'object') {
          worktreeMetaMap.set(wtId, { ...(worktreeMetaMap.get(wtId) || {}), ...meta });
        }
      }

      // unifiedTabs parts map session entityId -> custom tab label / worktreeId
      const tabParts = dbProf.prepare(
        `SELECT payload FROM profile_state_document_parts WHERE domain = 'workspaceSession' AND part_key LIKE '["unifiedTabs",%'`
      ).all();
      for (const row of tabParts) {
        const tabs = safeJsonParse(row.payload);
        if (!Array.isArray(tabs)) continue;
        for (const tab of tabs) {
          if (tab && tab.entityId) {
            tabBySessionId.set(tab.entityId, {
              label: tab.customLabel || tab.label || '',
              worktreeId: tab.worktreeId || '',
              agentSessionAgent: tab.agentSessionAgent || ''
            });
          }
        }
      }
    } catch {
      // Ignore transient profile DB read error
    } finally {
      dbProf.close();
    }
  }

  // Fallback display names from worktree usage history
  const worktreeHistoryMap = new Map();
  const wtHist = readJsonSafe(path.join(orcaDir, 'orca-usage-worktree-history.json'));
  if (wtHist && Array.isArray(wtHist.worktrees)) {
    for (const pair of wtHist.worktrees) {
      if (Array.isArray(pair) && pair[0] && pair[1]) {
        worktreeHistoryMap.set(String(pair[0]), String(pair[1]));
      }
    }
  }

  // 2. Build Workspace Index & longest-prefix path matcher
  const workspaceById = new Map();
  const pathEntryByNorm = new Map();

  const registerPathEntry = (info, priority = 1) => {
    if (!info || !info.normPath) return;
    const prev = pathEntryByNorm.get(info.normPath);
    if (!prev || priority >= prev.priority) {
      pathEntryByNorm.set(info.normPath, { info, priority });
    }
  };

  for (const fw of folderWorkspaces) {
    if (!fw || !fw.id) continue;
    const wsId = `folder:${fw.id}`;
    const folderPath = stripLongPrefix(fw.folderPath || '');
    const normPath = normalizeFsPath(folderPath);
    const isHomeDir = Boolean(normPath && normPath === HOME_NORM);
    const groupName = groupById.get(fw.projectGroupId)?.name || '';
    const projectName = fw.name || (isHomeDir ? '~ (홈)' : path.basename(folderPath) || wsId);
    const info = {
      workspaceId: wsId,
      projectKey: `orca:folder:${fw.id}`,
      projectName,
      worktreeName: '',
      displayLabel: projectName,
      groupName,
      folderPath,
      normPath,
      isHomeDir,
      isBot: false,
      workspaceKind: 'folder'
    };
    workspaceById.set(wsId, info);
    registerPathEntry(info, 2);
  }

  const allWorktreeIds = new Set([
    ...worktreeMetaMap.keys(),
    ...worktreeHistoryMap.keys()
  ]);
  for (const r of repoById.values()) {
    if (r && r.id && r.path) {
      allWorktreeIds.add(`${r.id}::${r.path}`);
    }
  }

  for (const wtId of allWorktreeIds) {
    const sepIdx = String(wtId).indexOf('::');
    if (sepIdx <= 0) continue;
    const repoId = wtId.slice(0, sepIdx);
    const wtPath = stripLongPrefix(wtId.slice(sepIdx + 2));
    const meta = worktreeMetaMap.get(wtId) || {};
    const repo = repoById.get(repoId);
    const proj = (meta.projectId && projectById.get(meta.projectId)) || projectByRepoId.get(repoId);
    const normPath = normalizeFsPath(wtPath);
    const isHomeDir = Boolean(normPath && normPath === HOME_NORM);

    const projectName = isHomeDir
      ? '~ (홈)'
      : (proj?.displayName || repo?.displayName || path.basename(wtPath) || wtId);
    const rawWtName = String(meta.displayName || worktreeHistoryMap.get(wtId) || '').trim();
    const worktreeName = (rawWtName && rawWtName !== '~' && rawWtName !== projectName) ? rawWtName : '';
    const displayLabel = worktreeName ? `${projectName} / ${worktreeName}` : projectName;
    const projectKey = meta.projectId
      ? `orca:project:${meta.projectId}`
      : (proj?.id ? `orca:project:${proj.id}` : `orca:repo:${repoId}`);
    const groupName = groupById.get(repo?.projectGroupId)?.name || '';

    const info = {
      workspaceId: wtId,
      projectKey,
      projectName,
      worktreeName,
      displayLabel,
      groupName,
      folderPath: wtPath,
      normPath,
      isHomeDir,
      isBot: false,
      workspaceKind: repo?.kind || 'git-worktree'
    };
    workspaceById.set(wtId, info);
    // Prefer entries that carry explicit worktree metadata or distinct worktree names
    const prio = worktreeName ? 4 : (meta.projectId ? 3 : 1);
    registerPathEntry(info, prio);
  }

  // Scan ~/.orca/bots/*
  const botsDir = path.join(HOME_DIR, '.orca', 'bots');
  try {
    if (fs.existsSync(botsDir)) {
      for (const ent of fs.readdirSync(botsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const botDir = path.join(botsDir, ent.name);
        const bot = readJsonSafe(path.join(botDir, 'bot.json'));
        if (!bot || !bot.id) continue;
        const normPath = normalizeFsPath(botDir);
        const projectName = `Orca 봇 · ${bot.name || ent.name}`;
        const info = {
          workspaceId: `bot:${bot.id}`,
          projectKey: `orca:bot:${bot.id}`,
          projectName,
          worktreeName: '',
          displayLabel: projectName,
          groupName: 'Bots',
          folderPath: botDir,
          normPath,
          isHomeDir: false,
          isBot: true,
          workspaceKind: 'bot'
        };
        workspaceById.set(info.workspaceId, info);
        registerPathEntry(info, 5);
      }
    }
  } catch {
    // Ignore bot directory read error
  }

  const pathEntries = [...pathEntryByNorm.values()]
    .map(x => x.info)
    .sort((a, b) => b.normPath.length - a.normPath.length);

  function matchByPath(rawPath) {
    const norm = normalizeFsPath(rawPath);
    if (!norm) return null;
    for (const entry of pathEntries) {
      if (entry.isHomeDir) {
        if (norm === entry.normPath) return entry;
        continue;
      }
      if (norm === entry.normPath || norm.startsWith(`${entry.normPath}/`)) {
        return entry;
      }
    }
    return null;
  }

  function resolveWorkspaceById(wsId) {
    if (!wsId) return null;
    const direct = workspaceById.get(wsId);
    if (direct) return direct;
    const sepIdx = String(wsId).indexOf('::');
    if (sepIdx > 0) {
      return matchByPath(wsId.slice(sepIdx + 2));
    }
    return null;
  }

  // 3. Orchestration DB (runs / tasks / dispatches / bots)
  const orchestrationBySessionId = new Map();
  const botSessionIds = new Set();
  const dbOrch = openReadOnlyDb(path.join(orcaDir, 'orchestration.db'));
  if (dbOrch) {
    try {
      try {
        for (const r of dbOrch.prepare(`SELECT session_id FROM bot_conversation_acts_for`).all()) {
          if (r && r.session_id) botSessionIds.add(String(r.session_id));
        }
      } catch {}

      const runsById = new Map();
      try {
        for (const r of dbOrch.prepare(`SELECT id, objective, coordinator_orca_session_id FROM runs WHERE legacy = 0`).all()) {
          runsById.set(r.id, r);
        }
      } catch {}

      const tasksById = new Map();
      try {
        for (const t of dbOrch.prepare(`SELECT id, run_id, parent_id, task_title, display_name, status FROM tasks`).all()) {
          tasksById.set(t.id, t);
        }
      } catch {}

      const workerByDispatchId = new Map();
      try {
        for (const w of dbOrch.prepare(`SELECT dispatch_id, state, stage, worktree_id, last_error, updated_at FROM worker_dispatches`).all()) {
          workerByDispatchId.set(w.dispatch_id, w);
        }
      } catch {}

      const presenceByDispatchId = new Map();
      try {
        for (const p of dbOrch.prepare(`SELECT dispatch_id, presence, report FROM worker_presence`).all()) {
          presenceByDispatchId.set(p.dispatch_id, p);
        }
      } catch {}

      try {
        const dispatches = dbOrch.prepare(
          `SELECT id, run_id, task_id, assignee_orca_session_id, creator_orca_session_id, depth, status, progress_note, last_heartbeat_at, progress_updated_at, dispatched_at, created_at FROM dispatch_contexts`
        ).all();
        for (const d of dispatches) {
          if (!d || !d.assignee_orca_session_id) continue;
          const run = runsById.get(d.run_id);
          const task = tasksById.get(d.task_id);
          const worker = workerByDispatchId.get(d.id);
          const pres = presenceByDispatchId.get(d.id);
          orchestrationBySessionId.set(d.assignee_orca_session_id, {
            dispatchId: d.id,
            runId: d.run_id,
            runObjective: run ? run.objective : '',
            coordinatorSessionId: run ? (run.coordinator_orca_session_id || '') : '',
            taskId: d.task_id,
            taskTitle: task ? (task.display_name || task.task_title || '') : '',
            creatorOrcaSessionId: d.creator_orca_session_id || (run ? (run.coordinator_orca_session_id || '') : ''),
            depth: Number(d.depth || 1),
            dispatchStatus: d.status || '',
            workerState: worker ? (worker.state || '') : '',
            worktreeId: worker ? (worker.worktree_id || '') : '',
            lastError: worker ? (worker.last_error || '') : '',
            presence: pres ? (pres.presence || '') : '',
            progressNote: d.progress_note || (pres ? (pres.report || '') : '')
          });
        }
      } catch {}
    } catch {
      // Ignore transient orchestration DB error
    } finally {
      dbOrch.close();
    }
  }

  // 4. Structured Agent Sessions (agent-session-domain.db)
  const sessions = [];
  const sessionByOrcaId = new Map();
  const sessionByNativeId = new Map();
  let liveSessionCount = 0;
  let openTurnCount = 0;

  const dbSess = openReadOnlyDb(path.join(orcaDir, 'agent-session-domain.db'));
  if (dbSess) {
    try {
      const chatStateBySession = new Map();
      try {
        for (const row of dbSess.prepare(`SELECT session_id, workspace_id, last_activity_at, derived_turn_item_id FROM journal_chat_state`).all()) {
          chatStateBySession.set(row.session_id, {
            workspaceId: row.workspace_id || '',
            lastActivityAt: Number(row.last_activity_at || 0),
            derivedTurnItemId: row.derived_turn_item_id || ''
          });
        }
      } catch {}

      const provActBySession = new Map();
      try {
        for (const row of dbSess.prepare(`SELECT session_id, MAX(last_activity_at) AS max_at FROM journal_provider_activity GROUP BY session_id`).all()) {
          provActBySession.set(row.session_id, Number(row.max_at || 0));
        }
      } catch {}

      const latestItemsStmt = dbSess.prepare(
        `SELECT item_id, sequence, kind, message_role, lifecycle_state, live_work, prompt, payload_json FROM journal_items WHERE session_id = ? ORDER BY sequence DESC LIMIT 3`
      );
      const runningItemsStmt = dbSess.prepare(
        `SELECT item_id, sequence, kind, message_role, lifecycle_state, live_work, prompt, payload_json FROM journal_items WHERE session_id = ? AND (lifecycle_state = 'running' OR live_work > 0) ORDER BY sequence DESC LIMIT 4`
      );

      const records = dbSess.prepare(`SELECT session_id, adopted_native_id, record_json FROM agent_session_records`).all();
      for (const row of records) {
        const rec = safeJsonParse(row.record_json);
        if (!rec) continue;

        const orcaSessionId = row.session_id;
        const provider = String(rec.provider || '').toLowerCase();
        const accountPath = rec.accountHome && rec.accountHome.path ? stripLongPrefix(rec.accountHome.path) : '';
        if (accountPath) {
          if (provider === 'claude') extraClaudeHomes.add(accountPath);
          else if (provider === 'codex') extraCodexHomes.add(accountPath);
          else if (provider === 'antigravity') extraAgHomes.add(accountPath);
        }

        const nativeIds = new Set();
        if (row.adopted_native_id) nativeIds.add(String(row.adopted_native_id));
        const chain = Array.isArray(rec.providerHandleChain) ? rec.providerHandleChain : [];
        for (const link of chain) {
          const h = link && link.handle;
          if (!h) continue;
          if (h.nativeId) nativeIds.add(String(h.nativeId));
          if (h.sessionId) nativeIds.add(String(h.sessionId));
          if (h.threadId) nativeIds.add(String(h.threadId));
        }
        const primaryNativeId = row.adopted_native_id || [...nativeIds][nativeIds.size - 1] || '';

        const chatState = chatStateBySession.get(orcaSessionId);
        const tab = tabBySessionId.get(orcaSessionId);
        const orch = orchestrationBySessionId.get(orcaSessionId) || null;
        const rawWsId = rec.location?.workspaceId || chatState?.workspaceId || tab?.worktreeId || '';
        const workspace = resolveWorkspaceById(rawWsId) || (orch?.worktreeId ? resolveWorkspaceById(orch.worktreeId) : null);

        const lease = rec.lease || {};
        const claimStatus = String(lease.claimStatus || 'released');
        const ownerPid = lease.ownerProcess && lease.ownerProcess.pid ? Number(lease.ownerProcess.pid) : 0;
        const hasDeath = Boolean(lease.deathEvidence);
        const isLive = claimStatus === 'live' && !hasDeath && (ownerPid <= 0 || isPidAlive(ownerPid));
        if (isLive) liveSessionCount++;

        const lastTurn = rec.lastTurn || null;
        let isTurnOpen = Boolean(lastTurn && lastTurn.state === 'open');
        if (
          isLive
          && orch
          && orch.dispatchStatus === 'dispatched'
          && orch.workerState
          && !/^(succeeded|failed|cancelled|settled|done|gone)$/i.test(orch.workerState)
        ) {
          isTurnOpen = true;
        }
        if (isLive && isTurnOpen) openTurnCount++;

        const realActivityMs = Math.max(
          Number(lastTurn?.at || 0),
          chatState ? chatState.lastActivityAt : 0,
          provActBySession.get(orcaSessionId) || 0
        );
        const nonLeaseRecUpdated = (rec.updatedAt && Number(rec.updatedAt) !== Number(lease.lastRenewedAt || 0))
          ? Number(rec.updatedAt)
          : 0;
        const lastActivityMs = realActivityMs || nonLeaseRecUpdated || Number(rec.createdAt || 0);

        let hasRunningItem = false;
        let isAwaitingPrompt = false;
        let journalSummary = '';

        if (isLive || lastActivityMs >= cutoff24h) {
          try {
            const runningRows = runningItemsStmt.all(orcaSessionId);
            if (runningRows.length > 0) hasRunningItem = true;
            for (const it of runningRows) {
              if (it.kind === 'tool-call' && it.lifecycle_state === 'running') {
                const parsed = safeJsonParse(it.payload_json);
                const tname = parsed?.body?.name || '';
                if (APPROVAL_TOOL_RE.test(tname)) {
                  isAwaitingPrompt = true;
                }
                if (!journalSummary) journalSummary = summarizeJournalItem(it);
              }
            }
            const latestRows = latestItemsStmt.all(orcaSessionId);
            for (const it of latestRows) {
              if (!journalSummary) journalSummary = summarizeJournalItem(it);
              if (journalSummary) break;
            }
          } catch {
            // Ignore transient item query error
          }
        }

        if (orch && orch.presence === 'prompt') {
          isAwaitingPrompt = true;
        }
        if (lastTurn && /wait|approval/i.test(String(lastTurn.state || ''))) {
          isAwaitingPrompt = true;
        }

        const rawTitle = rec.conversationName || tab?.label || lastTurn?.prompt || '';
        const info = {
          orcaSessionId,
          primaryNativeId,
          nativeIds: [...nativeIds],
          provider,
          workspaceId: rawWsId,
          workspace,
          title: oneLine(rawTitle, 72),
          model: rec.options?.model
            ? `${rec.options.model}${rec.options.effort ? ` (${rec.options.effort})` : ''}`
            : '',
          isLive,
          ownerPid,
          isTurnOpen: isTurnOpen || hasRunningItem,
          isAwaitingPrompt,
          isBotSession: botSessionIds.has(orcaSessionId) || Boolean(workspace && workspace.isBot),
          lastTurnState: lastTurn ? String(lastTurn.state || '') : '',
          lastTurnOutcome: lastTurn ? String(lastTurn.outcome || '') : '',
          lastTurnPrompt: lastTurn ? oneLine(lastTurn.prompt || '', 80) : '',
          journalSummary,
          lastActivityMs,
          orchestration: orch
        };

        sessions.push(info);
        sessionByOrcaId.set(orcaSessionId, info);
        for (const nid of nativeIds) {
          if (nid) sessionByNativeId.set(nid, info);
        }
      }
    } catch {
      // Ignore transient session DB error
    } finally {
      dbSess.close();
    }
  }

  // 5. Discover Orca multi-account isolated runtime homes
  const claudeProfilesDir = path.join(orcaDir, 'claude-profiles');
  try {
    if (fs.existsSync(claudeProfilesDir)) {
      for (const ent of fs.readdirSync(claudeProfilesDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const homeDir = path.join(claudeProfilesDir, ent.name, 'home');
        if (fs.existsSync(homeDir)) extraClaudeHomes.add(homeDir);
      }
    }
  } catch {
    // Ignore
  }

  const codexRuntimeHome = path.join(orcaDir, 'codex-runtime-home', 'home');
  try {
    if (fs.existsSync(path.join(codexRuntimeHome, 'state_5.sqlite'))) {
      extraCodexHomes.add(codexRuntimeHome);
    }
  } catch {
    // Ignore
  }

  const codexAccountsDir = path.join(orcaDir, 'codex-accounts');
  try {
    if (fs.existsSync(codexAccountsDir)) {
      for (const ent of fs.readdirSync(codexAccountsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const homeDir = path.join(codexAccountsDir, ent.name, 'home');
        if (fs.existsSync(path.join(homeDir, 'state_5.sqlite')) || fs.existsSync(path.join(homeDir, 'sessions'))) {
          extraCodexHomes.add(homeDir);
        }
      }
    }
  } catch {
    // Ignore
  }

  // 6. Read agent-hooks/last-status.db for live Orca terminal-pane agents
  const hookByNativeId = new Map();
  const dbHooks = openReadOnlyDb(path.join(orcaDir, 'agent-hooks', 'last-status.db'));
  if (dbHooks) {
    try {
      const hookRows = dbHooks.prepare(`SELECT key, value FROM rows WHERE key LIKE 'entry%'`).all();
      for (const row of hookRows) {
        const v = safeJsonParse(row.value);
        if (!v || typeof v !== 'object') continue;
        const ps = v.providerSession || {};
        const ap = v.agentPresence || {};
        const payload = v.payload || {};
        const nativeId = String(ps.id || ap.session || '');
        if (!nativeId) continue;
        const receivedAt = Number(v.receivedAt || v.stateStartedAt || v.turnStartedAt || 0);
        const prev = hookByNativeId.get(nativeId);
        if (prev && prev.receivedAt >= receivedAt) continue;

        const cwdPath = ps.cwd ? stripLongPrefix(ps.cwd) : '';
        const workspace = resolveWorkspaceById(v.worktreeId || '') || (cwdPath ? matchByPath(cwdPath) : null);
        hookByNativeId.set(nativeId, {
          nativeId,
          provider: String(v.source || ap.agent || '').toLowerCase(),
          state: String(payload.state || payload.mainAgent?.state || '').toLowerCase(),
          model: String(payload.model || ''),
          toolName: String(payload.toolName || ''),
          prompt: oneLine(payload.prompt || '', 80),
          lastMessage: oneLine(payload.lastAssistantMessage || '', 90),
          worktreeId: String(v.worktreeId || ''),
          cwd: cwdPath,
          receivedAt,
          workspace
        });
      }
    } catch {
      // Ignore transient hook DB read error
    } finally {
      dbHooks.close();
    }
  }
  const hooks = [...hookByNativeId.values()];

  return {
    available: true,
    running: orcaProcCount > 0 || lockAlive || liveSessionCount > 0,
    processCount: orcaProcCount,
    liveSessionCount,
    openTurnCount,
    workspaceCount: workspaceById.size,
    orcaDir,
    sessions,
    sessionByOrcaId,
    sessionByNativeId,
    hooks,
    hookByNativeId,
    workspaceById,
    matchByPath,
    resolveWorkspaceById,
    orchestrationBySessionId,
    extraHomes: {
      claude: [...extraClaudeHomes],
      codex: [...extraCodexHomes],
      antigravity: [...extraAgHomes]
    }
  };
}
