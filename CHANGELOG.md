# AI Desk Pet 변경 이력 (Changelog)

## v1.3.0-beta.3 (2026-12-02) · 베타
- **macOS 실시간 AI 작업 감지 누락 수정**:
  - `detectMacProcesses()`에서 macOS `ps -axo pid=,comm=,args=`가 `comm=`을 16자(`/Users/seungsoo/`)로 자르던 문제를 `ps -axo pid=,comm=` + `ps -wwaxo pid=,args=` 2단계 매핑으로 해결해 Claude CLI, Codex `app-server`/`codex`, Antigravity `agy` CLI 프로세스를 정확히 인식합니다.
  - Claude CLI의 실시간 세션 상태 파일(`sessions/<pid>.json`의 `status: "busy"` 및 `ai-title`)을 살아 있는 PID 기준으로 결합해 JSONL 턴 기록 전에도 즉시 `작업 중`으로 표시합니다.
  - Orca IDE `codex-accounts/*/home`, `agent-hooks/last-status.db`(터미널 창 에이전트 훅), 활성 `orchestration.db` 디스패치를 추가 연동하고 Orca 보일러플레이트 프롬프트 대신 실제 대화 제목을 표시합니다 (`codex.mjs` 스레드 조회 상한도 30→60 확대).
- **서버 비정상 종료 대비 UI 자가 복구(Watchdog) 및 재연결 표시**:
  - `desk-pet-window.jxa`에 5초 주기 `PetWatchdog` 타이머를 추가해 백엔드 `server.mjs`가 예기치 않게 종료되면 자동으로 재기동·재연결합니다.
  - `server.mjs`에 스냅샷 수집 예외 격리 및 전역 오류 로깅을 추가하고, `ui.html`이 서버 통신 연속 실패 시 `서버 재연결 중...` 상태를 표시하도록 개선했습니다.

## v1.3.0-beta.2 (2026-12-02) · 베타
- **macOS 위젯 미실행(터미널만 뜨고 펫이 안 뜨던 문제) 수정**:
  - `desk-pet-window.jxa`에서 `ObjC.registerSubclass`의 미존재 프로토콜 선언(`WKScriptMessageHandler`, `-2700` 오류)을 제거하고, `drawsBackground` 설정값을 JXA에서 유효한 `$(false)`로 수정했습니다 (`$.NO`가 `undefined`로 평가되던 문제).
  - 보더리스 `NSWindow` 서브클래스(`PetWindow`)와 안전 화면 프레임 조회(`getVisibleFrame`), GC 방지를 위한 ObjC 객체 참조 유지, BridgeSupport 상수 숫자 변환을 적용해 macOS 바탕화면에 펫 창이 즉시 표시되도록 개선했습니다.
- **macOS 실행 스크립트 및 우클릭 메뉴 개선**:
  - `01_AI_데스크펫_실행.command`가 UI 프로세스 기동(`UI_READY`) 및 `~/.ai-desk-pet/mac-ui.log`를 실제 검증하고, 독립 세션(`detached`/`setsid`)으로 분리 실행해 터미널 창을 닫아도 서버와 펫 UI가 함께 유지되며 이전 고아 `server.mjs` 프로세스를 정리하도록 보완했습니다.
  - 92px 미니 모드에서 HTML 메뉴가 잘리던 문제를 없애고 네이티브 `NSMenu` 우클릭 팝업(캐릭터 선택·새로고침·항상 위·알림·위치 초기화·종료)을 연결했습니다.
  - Git 저장소 내 `mac/` 폴더에서 직접 `.command`를 실행할 때도 프로젝트 루트를 자동 탐색하도록 수정하고, `mac/*.command` 및 `widget-mac/resolve-node.sh`에 실행 권한(`+x`)을 부여했습니다.

## v1.3.0-beta.1 (2026-11-29) · 베타
- **승인·오류 내역 직접 확인 및 수동 처리 (`오류 잔류` / `완료로 보내기` / `자동 복원`)**: 승인 대기·오류 작업 카드에 인라인 `내역 확인 ▾` 패널(전체 제목, 상세 사유, 원본 상태, 프로젝트·상위 작업, 갱신 시각)과 원클릭 처리 버튼을 추가했습니다. 처리 내역은 `~/.ai-desk-pet/task-overrides.json`에 저장되며 동일 세션에 새 활동이 생기면 자동으로 해제됩니다.
- **수집 정확도 개선**: Claude API 거부/오류 JSONL에서 `[object Object]` 및 `<synthetic>` 모델명이 노출되던 문제를 수정해 실제 오류 설명과 모델명을 표시하고, Orca 리스 하트비트(`lastRenewedAt`)가 유휴 세션의 최근 활동 시각을 덮어쓰지 않도록 보완했습니다.

## v1.2.1 (2026-11-29) · 정식 릴리즈
- 대시보드 상단의 프로젝트 필터 버튼 영역(`전체 프로젝트` 등)을 제거해 프로젝트 수가 늘어나도 UI가 세로로 비대해지지 않도록 정리했습니다.
- 상단 `Orca LIVE` 배지 및 각 작업 카드의 프로젝트·상위 작업 소속 표시는 그대로 유지합니다.

## v1.2.1-beta.1 (2026-11-29) · 베타
- 대시보드 상단의 프로젝트 필터 버튼 영역(`전체 프로젝트` 등)을 제거해 프로젝트 수가 늘어나도 UI가 세로로 비대해지지 않도록 정리했습니다.
- 상단 `Orca LIVE` 배지 및 각 작업 카드의 프로젝트·상위 작업 소속 표시는 그대로 유지합니다.

## v1.2.0 (2026-11-29) · 정식 릴리즈
- **Orca IDE 라이브 세션 추적 연동**: Orca의 `agent-session-domain.db`, `profile-state.db`, `orchestration.db`, `~/.gemini/antigravity-cli`, Orca Claude/Codex 격리 프로필을 읽기 전용(무토큰)으로 수집합니다.
- **프로젝트·서브에이전트 소속 자동 태깅**: 메인 세션과 모든 서브에이전트(`Claude`, `Antigravity`, `Codex`)가 Orca의 어느 실제 프로젝트/워크트리(`📁 ...`) 및 상위 작업(`↳ ... · 상위: ...`) 소속인지 자동 연결해 표시합니다. (Orca는 별도 쿼터 카드를 추가하지 않고 상단 `Orca LIVE` 배지와 프로젝트 필터로 표시)
- **프로젝트별 필터 & UI 개선**: Windows / macOS 위젯 대시보드에 프로젝트별 필터 버튼, `ORCA LIVE` 배지, 작업 카드 소속 라벨을 추가했고, CLI 터미널 모니터에 `[Orca IDE 프로젝트별 현황]` 섹션을 추가했습니다.

## v1.2.0-beta.1 (2026-11-29) · 베타
- **Orca IDE 라이브 세션 추적 연동**: Orca의 `agent-session-domain.db`, `profile-state.db`, `orchestration.db`, `~/.gemini/antigravity-cli`, Orca Claude/Codex 격리 프로필을 읽기 전용(무토큰)으로 수집합니다.
- **프로젝트·서브에이전트 소속 자동 태깅**: 메인 세션과 모든 서브에이전트(`Claude`, `Antigravity`, `Codex`)가 Orca의 어느 실제 프로젝트/워크트리(`📁 ...`) 및 상위 작업(`↳ ... · 상위: ...`) 소속인지 자동 연결해 표시합니다. (Orca는 별도 쿼터 카드를 추가하지 않고 상단 `Orca LIVE` 배지와 프로젝트 필터로 표시)
- **프로젝트별 필터 & UI 개선**: Windows / macOS 위젯 대시보드에 프로젝트별 필터 버튼, `ORCA LIVE` 배지, 작업 카드 소속 라벨을 추가했고, CLI 터미널 모니터에 `[Orca IDE 프로젝트별 현황]` 섹션을 추가했습니다.

## v1.1.0 (2026-11-27) · 정식 릴리즈
- **대시보드 확장 시 펫 얼굴 유지**: 대시보드를 펼친 상태에서도 상단 말풍선 왼쪽에 펫 아바타·표정·애니메이션·상태 배지가 그대로 표시됩니다.
- **캐릭터 3종 선택 옵션 (`로봇`, `호바기`, `도롱이`)**: 말풍선 상단 버튼, 펫 얼굴 클릭 순환, 우클릭/트레이 메뉴를 통해 캐릭터를 전환하고 설정 파일에 자동 저장합니다.
- **리셋 예정일 표기 개선**:
  - **Claude**: 로컬 `plan-usage-history.json`의 과거 초기화 구간을 분석해 7일/5시간 리셋 예정 추정 시각을 표시합니다. (기존 캐시 시각은 툴팁 상세 정보로 이동)
  - **Antigravity**: 로컬 잔여% 미제공을 명시하고 일일 자정 토큰 집계 초기화 카운트다운을 표시합니다.
- **레이아웃 개선**: 프로바이더 3개 카드(`Codex`, `Claude`, `Antigravity`)가 한 줄 3열로 나란히 배치되도록 조정했습니다.
- **버전별 릴리즈·베타 관리 도입**: `version.json` 기반 런타임 채널 분기(`stable` / `beta`) 및 버전별 아카이브(`dist/releases/v<ver>/`, `dist/beta/v<ver>/`) 빌드 체계를 추가했습니다.

## v1.1.0-beta.2 (2026-11-27) · 베타
- 말풍선, 선택 버튼, 우클릭/트레이 메뉴의 캐릭터 표시 이름을 `로봇`, `호바기`, `도롱이`로 정리했습니다.

## v1.1.0-beta.1 (2026-11-27) · 베타
- 확장 대시보드 내 펫 얼굴 유지, Claude 리셋 예정 추정 시각 및 Antigravity 자정 토큰 초기화 안내, 캐릭터 3종을 최초 도입했습니다.

## v1.0.0 (2026-11-27) · 최초 정식 릴리즈
- Windows / macOS 통합 데스크탑 위젯 및 CLI 터미널 모니터 최초 공개 (`Codex`, `Claude`, `Antigravity`, 외부 JSON 연동).
