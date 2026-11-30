# GitHub Pages 공개 배포

웹 화면은 HTML/CSS/JavaScript 정적 사이트이며 음원 채보는 방문자의 브라우저에서 실행됩니다.
파일·탭 소리 방식은 별도 서버 없이 사용할 수 있습니다. 공유 없는 유튜브 자동 입력은
별도 음원 준비 서버를 연결해야 하며, 서버 코드는 `server/`에 분리되어 있습니다.

## 배포 구성

- `.github/workflows/pages.yml`: `main`에 변경 사항을 올리면 검증 후 배포합니다.
- `dist/`: GitHub Pages가 제공할 실제 사이트입니다.
- `tools/check-*.cjs`: 분석, 악보, 저장, 재생 검증입니다.
- `server/`: 선택적으로 배포하는 링크 음원 준비 API와 Docker 설정입니다.
- `dist/.nojekyll`: 정적 파일을 그대로 제공합니다.

저장소의 **Settings → Pages → Build and deployment → Source**에서
**GitHub Actions**를 선택합니다. 이후 Actions의 배포가 성공하면 그 실행에
표시되는 Pages URL을 사용합니다. 공개 저장소와 Pages의 HTTPS 주소를
사용하면 방문자가 ChatGPT나 GitHub에 로그인하지 않아도 사이트를 이용할 수
있습니다. 저장소 이름이나 사용자 이름을 바꾸면 배포 주소도 확인해야 합니다.

## 악보 저장의 범위

각 방문자의 악보는 해당 브라우저의 IndexedDB에 저장됩니다. GitHub 저장소에
음원이나 개인 악보를 업로드하지 않습니다. 같은 기기와 브라우저에서 다시
열면 저장한 악보 목록을 사용할 수 있습니다. 계정 기반 동기화나 공동 악보
게시판은 포함되어 있지 않습니다.

다른 브라우저, 기기 또는 다른 도메인으로 이동할 때는 **악보 모음 백업**을
내보낸 뒤 새 사이트에서 **백업 불러오기**를 사용하세요. 원곡 음원 파일은
백업에 포함하지 않으므로 별도로 보관해야 합니다. 브라우저 데이터를 지우거나
저장 공간이 부족해지면 로컬 악보가 삭제될 수 있으므로 백업을 권장합니다.

## 공개할 파일

배포 파일에는 방문자가 선택한 음원, 브라우저 저장 데이터, 비밀 키가 없습니다.
다른 호스팅 환경의 `.openai/` 설정과 Git 이력은 GitHub용 배포 사본에
포함하지 않습니다. 원곡 녹음 파일도 포함하지 않습니다.

## 정확도와 연주 안내

자동 분석은 낮은 음역의 주기성과 음의 시작/끝을 추정합니다. 합주 음원에서
베이스 악기만 분리하는 모델은 아닙니다. 표시되는 손가락과 슬랩/팝은 사용자가
선택한 연주 방식에 따른 추천 편곡이며, 원곡의 연주법 판정이 아닙니다.

4현 E–A–D–G, 5현 B–E–A–D–G, 6현 B–E–A–D–G–C 표준 튜닝을 지원합니다.
결과를 원음과 비교해 음정, 박자, 운지와 기법을 확인하세요.

## 참고 문서

- [GitHub Pages 소개](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)
- [GitHub Pages Actions 배포](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
- [브라우저 저장 공간과 데이터 유지](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)


## 유튜브 링크 입력

유튜브 입력은 두 경로를 구분합니다. `service-config.js`에 공개 서비스 주소가 연결되면
`link-audio-source.js`가 서버 작업을 요청하고 WAV를 받아 기존 분석 Worker에 넘깁니다.
이 경로에는 탭 공유나 실시간 영상 재생이 필요하지 않습니다. 배포·연결 방법은
[공유 없는 링크 분석 연결](LINK-AUDIO-SERVICE.md)을 참조합니다.

서버 주소가 비어 있으면 자동 링크 모드는 연결 대기로 표시하고 비활성화합니다.
서버 코드가 저장소에 있는 것만으로 기능이 연결됐다고 표시하지 않습니다.
방문자가 **탭 소리로 직접 만들기**를 선택한 경우에는 PC Chrome·Edge에서 공유한
현재 탭의 소리를 받습니다. 이 경로는 공유 승인과 실제 재생 시간이 필요합니다.
어느 경우에도 관리자 API 키를 정적 사이트에 배포하지 않습니다.

`tab-audio-capture.js`와 `tab-audio-worklet.js`가 오디오 트랙에서 PCM/WAV를 만들고,
`youtube-source.js`가 원본 영상 표시·공유·녹음 상태를 관리합니다. `generator.js`가 기존
분석 Worker로 전달합니다. 분석 결과의 `youtubeStart`는 영상의 구간 시작 초를 나타냅니다.
자동 저장과 JSON 내보내기에도 보존하며, 기존 `firstDownbeat`는 받은 소리 내부 시간입니다.

기본 모드는 `captureMode: "full"`이며, 메타데이터로 영상 길이를 확인한 다음
공유 승인 후 처음부터 자동 수집합니다. `captureMode: "range"`는 원본 영상의
`rangeStart`/`rangeEnd`(초)를 받아 해당 구간 끝에서 자동 분석합니다. 전체 길이가
8분을 넘으면 부분 구간을 지정해야 하며, 조용히 앞부분만 잘라 전체라고 표시하지 않습니다.
중간 종료된 입력은 실제 받은 길이의 부분 악보로 저장합니다. 캡처와 YouTube 제어의
브라우저 이벤트 지연 때문에 원본과의 샘플 단위 정렬은 보장하지 않습니다.

재생 바의 `barSongVolume`/`barGuideVolume`/`barClickVolume`은 기존 믹서와 같은
환경설정·오디오 경로를 사용합니다. 재생 바 높이를 자동 스크롤 판정에 반영합니다.

탭 소리 방식은 서버 배포 없이 사용할 수 있지만 브라우저별 탭 오디오 지원 여부와 영상의 임베드 허용에
따라 이용 가능 범위가 달라집니다. 테스트에 포함된 가짜 미디어 객체로 외부 YouTube
연결이나 브라우저의 실제 공유 허가 성공을 검증했다고 주장하지 마세요.
