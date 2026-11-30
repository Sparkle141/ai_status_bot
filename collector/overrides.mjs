import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJsonSafe } from './utils.mjs';

const SEVEN_DAYS_MS = 7 * 86400 * 1000;

export function getOverridesFilePath() {
  if (process.env.AI_OVERRIDES_FILE && process.env.AI_OVERRIDES_FILE.trim()) {
    return path.resolve(process.env.AI_OVERRIDES_FILE.trim());
  }
  return path.join(os.homedir(), '.ai-desk-pet', 'task-overrides.json');
}

export function makeTaskKey(providerId, taskId) {
  return `${String(providerId || '')}:${String(taskId || '')}`;
}

export function loadOverrides(nowMs = Date.now()) {
  const fp = getOverridesFilePath();
  const raw = readJsonSafe(fp);
  const cutoff = nowMs - SEVEN_DAYS_MS;
  const overrides = {};
  if (raw && raw.overrides && typeof raw.overrides === 'object') {
    for (const [key, entry] of Object.entries(raw.overrides)) {
      if (!entry || typeof entry !== 'object') continue;
      const action = String(entry.action || '');
      if (action !== 'done' && action !== 'keep_error') continue;
      const handledAtMs = Number(entry.handledAtMs || 0);
      if (handledAtMs > 0 && handledAtMs < cutoff) continue;
      overrides[key] = {
        taskKey: String(entry.taskKey || key),
        action,
        baseUpdatedMs: Number(entry.baseUpdatedMs || 0),
        baseStatus: String(entry.baseStatus || ''),
        handledAtMs: handledAtMs || nowMs,
        title: String(entry.title || '').slice(0, 120)
      };
    }
  }
  return { version: 1, overrides };
}

export function saveOverrides(data, nowMs = Date.now()) {
  const fp = getOverridesFilePath();
  const cutoff = nowMs - SEVEN_DAYS_MS;
  const pruned = {};
  const src = data && data.overrides && typeof data.overrides === 'object' ? data.overrides : {};
  for (const [key, entry] of Object.entries(src)) {
    if (!entry || typeof entry !== 'object') continue;
    const action = String(entry.action || '');
    if (action !== 'done' && action !== 'keep_error') continue;
    const handledAtMs = Number(entry.handledAtMs || 0);
    if (handledAtMs > 0 && handledAtMs < cutoff) continue;
    pruned[key] = {
      taskKey: String(entry.taskKey || key),
      action,
      baseUpdatedMs: Number(entry.baseUpdatedMs || 0),
      baseStatus: String(entry.baseStatus || ''),
      handledAtMs: handledAtMs || nowMs,
      title: String(entry.title || '').slice(0, 120)
    };
  }
  const payload = { version: 1, overrides: pruned };
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return payload;
}

export function setTaskOverride(
  { taskKey, action, baseUpdatedMs = 0, baseStatus = '', title = '' },
  nowMs = Date.now()
) {
  const key = String(taskKey || '').trim();
  if (!key) throw new Error('taskKey is required');
  const current = loadOverrides(nowMs);
  if (action === 'clear') {
    delete current.overrides[key];
    return saveOverrides(current, nowMs);
  }
  if (action !== 'done' && action !== 'keep_error') {
    throw new Error(`Unsupported override action: ${action}`);
  }
  current.overrides[key] = {
    taskKey: key,
    action,
    baseUpdatedMs: Number(baseUpdatedMs || 0),
    baseStatus: String(baseStatus || ''),
    handledAtMs: nowMs,
    title: String(title || '').slice(0, 120)
  };
  return saveOverrides(current, nowMs);
}

export function clearTaskOverride(taskKey, nowMs = Date.now()) {
  return setTaskOverride({ taskKey, action: 'clear' }, nowMs);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const [cmd, taskKey, action, baseUpdatedMs, baseStatus] = process.argv.slice(2);
  if (cmd === 'list' || !cmd) {
    process.stdout.write(JSON.stringify(loadOverrides(), null, 2) + '\n');
  } else if (cmd === 'set' && taskKey && action) {
    const out = setTaskOverride({
      taskKey,
      action,
      baseUpdatedMs: Number(baseUpdatedMs || 0),
      baseStatus: baseStatus || ''
    });
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  } else if (cmd === 'clear' && taskKey) {
    const out = clearTaskOverride(taskKey);
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  } else {
    process.stderr.write('Usage: overrides.mjs [list | set <taskKey> <done|keep_error|clear> [baseUpdatedMs] [baseStatus] | clear <taskKey>]\n');
    process.exit(1);
  }
}
