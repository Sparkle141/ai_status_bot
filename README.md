# AI Desk Pet — 통합 데스크탑 AI 모니터 위젯

지피티, 클로드, 제미나이 사용량 확인하느라 머리 깨질 것 같았다면 주목.

회사·종류를 가리지 않고 로컬에서 구동 중인 AI 작업 상태(**지금 하는 작업 / 잔여 사용량 / 완료·승인대기·보류·오류**)를 데스크탑에 항상 띄워 두고 한눈에 확인하는 무설치(Zero-Install) 위젯입니다.

- **배포용 압축 파일(`dist/`)**:
  - 최신 정식본 별칭: `dist/AI-Desk-Pet-Windows.zip`, `dist/AI-Desk-Pet-Mac.zip`
  - 버전별 정식 아카이브: `dist/releases/v<버전>/AI-Desk-Pet-v<버전>-Windows.zip` 등
  - 버전별 베타 아카이브: `dist/beta/v<버전>/AI-Desk-Pet-v<버전>-Windows.zip` 등
- **버전·변경 이력**: [version.json](version.json) · [CHANGELOG.md](CHANGELOG.md)

### 버전별 릴리즈 및 베타 빌드 방법
```bash
# 정식 릴리즈 패키징 (dist/releases/v<버전>/ + 최신 별칭 갱신)
node scripts/build-dist.mjs --channel stable --version 1.2.1

# 베타 릴리즈 패키징 (dist/beta/v<버전>/, 정식본 별칭 미변경, BETA 배지 및 별도 상태 파일 사용)
node scripts/build-dist.mjs --channel beta --version 1.3.0-beta.3
```

---

## 1. 실행 방법 (Windows)

1. **데스크탑 위젯 (추천):** `01_AI_데스크펫_실행.cmd` 더블클릭
   - 콘솔 창 없이 바탕화면 우측 하단에 **미니 펫 + 상태 배지(`현재 작업 중 N개` 등)**가 뜹니다.
   - **왼쪽 클릭**: 대시보드 펼치기 / 접기 (펼친 상태에서도 상단에 펫 얼굴·표정 유지)
   - **승인·오류 직접 확인/처리**: 대시보드 카드의 `내역 확인 ▾`으로 상세 오류·승인 사유를 확인하고 `오류 잔류` / `완료로 보내기` / `자동 복원` 버튼으로 즉시 상태를 정리할 수 있습니다.
   - **캐릭터 선택**: `로봇`, `호바기`, `도롱이` 3종 중 선택 (상단 버튼, 펫 클릭 순환, 우클릭/트레이 메뉴)
   - **드래그**: 원하는 위치로 이동 (위치 및 선택 캐릭터 자동 저장)
   - **우클릭** 또는 **트레이 아이콘 메뉴**: 캐릭터 선택, 새로고침, 항상 위(Topmost) 전환, 알림 토스트 음소거, 위치 초기화, 종료
2. **가벼운 CMD 터미널 모니터:** `02_터미널_모니터_실행.cmd` 더블클릭
   - 5초 간격으로 모든 AI 작업과 잔여 사용량을 콘솔 창에 출력합니다.

---

## 2. 펫 상태 표시 기준

| 상태 | 색상 / 뱃지 | 의미 |
| --- | --- | --- |
| **승인 대기** (`approval`) | 노랑 `!` (강조 흔들림 + 알림) | 사용자 승인/응답/피드백 입력이 필요한 상태 |
| **오류** (`error`) | 빨강 `×` (`X X` 표정 + 알림) | 도구 실행 오류, 한도 초과, 비정상 종료 발생 |
| **작업 중** (`running`) | 초록 `●` (활기찬 바운스) | 현재 백그라운드/프론트에서 추론·명령 실행 진행 중 |
| **보류** (`paused`) | 파랑 `⏸` | 모델 용량 대기(`at capacity` 재시도 카운트다운) 또는 유휴 보류 |
| **완료** (`done`) | 연두 `✓` (`^ ^` 표정) | 최근 10분 이내 작업 완료 |
| **휴식 중** (`idle`) | 회색 `z` (`- -` 표정) | 활성 작업 없음 |

---

## 3. 프로바이더별 데이터 수집 방식 (토큰 소모 없음)

- **OpenAI Codex (앱 / CLI / 서브에이전트 / `/goal`)**
  - `~/.codex/state_5.sqlite`, `logs_2.sqlite`, `goals_1.sqlite`, 세션 `rollout` JSONL
  - `rate_limits` 기반 잔여량(%) 및 초기화 예정 시각 표시
- **Anthropic Claude (데스크탑 / Cowork VM / Code 탭 / CLI)**
  - `AppData\Local\Claude-Data\...`, `logs\main.log`, `coworkd.log`, `plan-usage-history.json`, `~/.claude/`
  - 5시간 / 7일 캐시 잔여량(%) 및 히스토리 기반 리셋 예정 추정 시각 표시
- **Google Antigravity (앱 / `agy` CLI)**
  - `~/.gemini/antigravity/conversation_summaries.db`, `~/.gemini/antigravity-cli/conversation_summaries.db`, `brain/*/transcript.jsonl`
  - 로컬 잔여 % 캐시 파일이 제공되지 않으므로 **오늘 누적 토큰 수**와 일일 자정 토큰 집계 초기화 안내를 표시
- **Orca IDE 라이브 세션 · 프로젝트 소속 연동 (무토큰)**
  - `%APPDATA%\orca` (`agent-session-domain.db`, `profile-state.db`, `orchestration.db`, `claude-profiles/`, `codex-runtime-home/`) 및 `~/.orca/bots/`
  - 별도 쿼터 카드 대신 `Orca LIVE` 상태 배지와 각 작업/서브에이전트 카드의 Orca 프로젝트·상위 작업 소속 표시를 제공합니다.
- **기타 AI / 외부 연동 (Cursor, Ollama, LM Studio, Windsurf, Gemini CLI, Aider 등)**
  - 실행 중인 AI 프로세스 자동 감지
  - `%USERPROFILE%\.ai-desk-pet\external\*.json` 경로에 아래 형식의 JSON 파일을 쓰면 어떤 AI·스크립트든 위젯에 즉시 통합 표시됩니다.

```json
{
  "provider": "my-agent",
  "providerName": "사내 자동화 봇",
  "shortName": "Bot",
  "color": "#A855F7",
  "title": "자료 정리 배치",
  "status": "approval",
  "statusDetail": "승인 대기",
  "summary": "최종 내보내기 확인 필요",
  "remainingPct": 80,
  "quotaLabel": "일일 잔여",
  "model": "custom-model"
}
```
