import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectAllStatus } from './collect-ai-status.mjs';
import { oneLine } from './utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readVersionMeta() {
  try {
    const vp = path.join(__dirname, '..', 'version.json');
    if (fs.existsSync(vp)) {
      const obj = JSON.parse(fs.readFileSync(vp, 'utf8'));
      const version = String(obj.version || '1.2.1');
      const isBeta = String(obj.channel || 'stable').toLowerCase() === 'beta';
      return { version, isBeta };
    }
  } catch {}
  return { version: '1.2.1', isBeta: false };
}

const STATE_ICON = {
  approval: '!',
  error: 'X',
  running: '●',
  paused: '⏸',
  done: '✓',
  idle: '·'
};

function render() {
  const data = collectAllStatus();
  const ver = readVersionMeta();
  const verTag = `v${ver.version}${ver.isBeta ? ' [BETA]' : ''}`;
  console.log('================================================================================');
  console.log(`  AI 통합 실시간 모니터 ${verTag} (토큰 소모 없음)  |  ${data.generatedAtKst} KST`);
  console.log('================================================================================');
  console.log(`  종합 상태: ${data.petSpeech}`);
  console.log(`  요약 카운트: 승인대기 ${data.counts.approval} | 오류 ${data.counts.error} | 작업중 ${data.counts.running} | 보류 ${data.counts.paused} | 완료 ${data.counts.done}`);

  console.log('\n[프로바이더별 구동 상태 · 잔여 사용량]');
  for (const p of data.providers) {
    const q = p.quota || {};
    const qText = q.available
      ? `${q.primaryLabel} ${q.primaryValueText}${q.secondaryText ? ` (${q.secondaryText})` : ''}${q.resetText ? ` · ${q.resetText}` : ''}`
      : `${q.primaryLabel || '사용량'} ${q.primaryValueText || '-'}${q.resetText ? ` · ${q.resetText}` : ''}`;
    const noteTxt = p.note ? ` | 참고: ${p.note}` : '';
    console.log(`  - ${p.name.padEnd(12, ' ')} [${p.processDetail}]  ${qText}${noteTxt}`);
  }

  if (data.orca && data.orca.available) {
    const orcaState = data.orca.running
      ? `실행 중 · 라이브 세션 ${data.orca.liveSessionCount}개`
      : '대기 중';
    console.log(`\n[Orca IDE 프로젝트별 현황] (${orcaState})`);
    const orcaProjects = (data.projects || []).filter(p => p.isOrca);
    if (orcaProjects.length === 0) {
      console.log('  추적된 Orca 프로젝트 작업이 없습니다.');
    } else {
      for (const proj of orcaProjects) {
        const provTxt = proj.providers && proj.providers.length ? ` (${proj.providers.join(', ')})` : '';
        console.log(`  - ${proj.name}: 활성 ${proj.activeCount} / 전체 ${proj.totalCount}${provTxt}`);
      }
    }
  }

  const active = data.tasks.filter(t => t.status !== 'done');
  console.log(`\n[진행·대기·오류 작업 (${active.length}건)]`);
  if (active.length === 0) {
    console.log('  현재 활성 또는 주의가 필요한 작업이 없습니다.');
  } else {
    for (const t of active.slice(0, 15)) {
      const icon = STATE_ICON[t.status] || '·';
      const sub = t.isSubagent ? '[서브] ' : '';
      const projTag = t.projectLabel ? ` [소속: ${oneLine(t.projectLabel, 30)}]` : '';
      const liveTag = t.orcaLive ? ' [LIVE]' : '';
      const ovTag = t.userOverride && t.userOverride.action === 'keep_error' ? ' [오류 잔류]' : '';
      console.log(`  ${icon} [${t.providerName}]${projTag}${liveTag}${ovTag} ${sub}${t.title}  (${t.statusLabel} · ${t.updatedRel})`);
      const showCwd = t.cwd && t.cwd !== t.projectName && t.cwd !== t.projectLabel;
      console.log(`    상태: ${t.statusDetail} | 모델: ${t.model}${showCwd ? ` | 폴더: ${t.cwd}` : ''}`);
      if (t.isSubagent && t.parentTitle) {
        console.log(`    상위: ${oneLine(t.parentTitle, 64)}`);
      }
      console.log(`    작업: ${oneLine(t.summary, 96)}`);
    }
  }

  const done = data.tasks.filter(t => t.status === 'done');
  console.log(`\n[최근 완료 작업 (${Math.min(done.length, 6)} / ${done.length}건)]`);
  if (done.length === 0) {
    console.log('  없음');
  } else {
    for (const t of done.slice(0, 6)) {
      const sub = t.isSubagent ? '[서브] ' : '';
      const projTag = t.projectLabel ? ` [소속: ${oneLine(t.projectLabel, 26)}]` : '';
      const ovTag = t.userOverride && t.userOverride.action === 'done' ? ' [수동 완료]' : '';
      console.log(`  ✓ [${t.providerName}]${projTag}${ovTag} ${sub}${oneLine(t.title, 44)} (${t.statusDetail}, ${t.updatedRel})`);
      if (t.isSubagent && t.parentTitle) {
        console.log(`    상위: ${oneLine(t.parentTitle, 64)}`);
      }
      console.log(`    ${oneLine(t.summary, 96)}`);
    }
  }

  if (data.adapterErrors.length > 0) {
    console.log(`\n[수집기 경고] ${data.adapterErrors.join(' | ')}`);
  }
  console.log('================================================================================');
}

render();
