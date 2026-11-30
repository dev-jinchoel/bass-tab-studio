# 링크 음원 준비 서버

유튜브 동영상 ID를 받아 공개 음원을 준비하고, 선택한 구간을 mono 22,050 Hz
PCM16 WAV로 변환합니다. 방문자가 노래를 재생하거나 탭 소리를 공유할 필요는
없습니다. 받은 WAV를 기존 웹페이지의 분석 Worker가 처리합니다. 이 서버 자체는
베이스 분리 AI 또는 음표 채보 엔진이 아닙니다.

**소스 준비와 서버 운영은 다릅니다.** GitHub Pages는 이 Python 서버를 실행하지
않습니다. Docker 웹 서비스를 실제 배포하고 프런트엔드에 해당 HTTPS 주소를
연결해야 링크 자동 분석이 작동합니다. 이 저장소에 코드가 있다는 사실만으로
공개 서버가 운영되고 있거나 모든 유튜브 영상의 수집이 검증되었다고 판단하지 마세요.

## 실행과 배포

저장소 루트에서:

```sh
docker build -t bass-link-service server
docker run --rm -p 8080:8080 \
  -e BASS_ALLOWED_ORIGINS=https://dev-jinchoel.github.io \
  bass-link-service
```

Docker 웹 서비스 설정은 Dockerfile `server/Dockerfile`, 빌드 문맥 `server/`,
상태 확인 경로 `/health`입니다. 플랫폼이 지정한 `PORT`를 사용합니다.
서버는 비관리자 계정으로 실행하고, 작업별 임시 디렉터리만 사용합니다.
공개 HTTPS 역방향 프록시 뒤에 배치하세요. 이 소규모 stdlib HTTP 서비스에는
TLS 종료·분산 작업 큐·영구 저장소가 없습니다. **인스턴스는 1개**로 설정해야
요청 생성과 상태 조회가 같은 메모리 저장소를 사용합니다.

개발 환경에서 직접 실행하려면 Python 3.11+, ffmpeg, Node.js 22+가 필요합니다.

```sh
python -m pip install -r server/requirements.txt
python server/service.py
```

`BASS_ALLOWED_ORIGINS`는 정확한 브라우저 origin 목록입니다. URL 경로나 `*`를
넣지 않습니다. 로컬 프런트엔드로 검사할 때만 해당 로컬 origin을 추가합니다.

## API 계약 (protocol 1)

| 요청 | 결과 |
| --- | --- |
| `GET /health` | `{status:"ok", protocol:1, maxDuration:480}` |
| `POST /v1/jobs` | `202 {jobId, token, status:"queued"}` |
| `GET /v1/jobs/{jobId}` | 상태·진행률·메시지와 준비 완료 시 `result` |
| `GET /v1/jobs/{jobId}/audio` | 준비된 WAV 바이너리 |
| `DELETE /v1/jobs/{jobId}` | 작업 취소 및 임시 음원 제거 |

POST 본문은 `application/json`이며 다음 필드만 받습니다.

```json
{"videoId":"ctAMLdnQUfI","captureMode":"range","rangeStart":45,"rangeEnd":90}
```

전체 모드는 `{videoId, captureMode:"full"}`입니다. `videoId`는 11자리의 엄격한
동영상 ID만 허용하며 서버는 이를 고정된 YouTube URL에 넣습니다. 임의 URL,
다운로더 옵션, 쿠키, 프록시, 파일 경로를 받는 API는 없습니다.

생성 이후 상태·오디오·취소 요청에는 `Authorization: Bearer <token>`이 필요합니다.
토큰은 응답을 받은 탭의 메모리에만 유지하고, URL·로그·저장 악보에 넣지 마세요.
준비된 파일을 받은 뒤 DELETE를 호출해 즉시 제거하세요. 요청은 허용된 `Origin`
헤더가 있어야 하며, 인증 없는 상태·오디오 조회는 허용하지 않습니다.

상태는 `queued`, `fetching`, `converting`, `ready`, `error`, `cancelled`입니다.
진행률 `progress`는 0–1의 단계별 안내값으로, 실제 다운로드 바이트 비율은 아닙니다.
상태 응답 예:

```json
{
  "jobId":"작업 ID",
  "status":"ready",
  "progress":1,
  "message":"음원 준비가 끝났어요. 이제 기기에서 타브를 분석해요.",
  "result":{
    "videoId":"ctAMLdnQUfI",
    "title":"영상 제목",
    "duration":45,
    "youtubeStart":45,
    "captureMode":"range",
    "rangeStart":45,
    "rangeEnd":90,
    "contentType":"audio/wav"
  }
}
```

`duration`은 실제 WAV의 길이, `youtubeStart`와 `rangeStart`는 원본 영상의 시작
초입니다. `rangeEnd`는 시작 초+실제 WAV 길이입니다. 프런트엔드의 `firstDownbeat`는
이 WAV 내부의 상대 시간이므로 `youtubeStart`와 합치지 마세요.

HTTP 오류는 `{error:{code,message}}`, 처리 중 오류는 상태 응답의 `code/message`로
전달합니다. 서버의 원본 오류 출력이나 스트리밍 URL은 응답에 넣지 않습니다.

## 처리 범위와 운영 한도

- 분석 구간 1–480초. 원본 길이 최대 2시간, 다운로드 파일 최대 80 MiB.
- 전체 모드의 영상이 8분을 넘으면 `TOO_LONG`으로 끝납니다. 조용히 앞부분만 자르지 않습니다.
- 전체 모드는 반올림된 영상 메타데이터의 초로 자르지 않고 실제 오디오 끝까지 받습니다.
  변환 출력은 481초로 제한한 뒤 실제 WAV가 480초를 넘으면 결과를 거절합니다.
  부분 모드는 지정한 시간으로 자르고, 0.05초를 넘게 부족한 파일은 거절합니다.
- 단일 작업자와 최대 4개 대기 작업, 보관 중 작업 최대 12개입니다.
- IP별 시간당 8개, 서버 전체 시간당 30개로 제한합니다. 임의의 전달 헤더를 신뢰하지
  않으므로 역방향 프록시 뒤에서는 같은 프록시 주소의 요청들이 IP 한도를 공유할 수
  있습니다. 운영 서비스의 앞단에서 추가 요청 제한을 설정하세요.
- 메타데이터 75초, 다운로드 300초, 변환 90초 제한과 디스크·출력 크기 제한이 있습니다.
- 완료·오류·취소 후 최대 20분 동안 작업 상태를 보관하고 음원은 삭제 요청 또는 만료로
  제거합니다. 미완료 작업도 생성 후 20분이 지나면 취소할 수 있습니다.
- 종료·재배포 시 상태가 사라집니다. 영구 음원 보관 서비스로 사용하지 않습니다.
- 현재 컨테이너에는 AI 음원 분리 모델이 없습니다. 브라우저 DSP의 정확도 한계는 유지됩니다.

제공처가 로그인을 요구하거나 영상 접근을 제한하거나 서버 요청을 차단하면 오류로
종료합니다. 사용자 쿠키, 브라우저 프로필, PoToken 제공 플러그인, 공용 우회 프록시,
DRM 우회는 제공하지 않습니다. 호스팅 서버의 IP에서 실제 공개 영상의 음원이
받아지는지 별도 확인해야 하며, 배포 성공이나 `/health` 성공은 이 확인을 대신하지 않습니다.

## 검증

```sh
python -m unittest discover -s server/tests -p 'test_*.py'
```

검사에는 실제 로컬 HTTP 요청, 토큰·CORS·입력 검증, 대기열·요청 제한, TTL,
취소 후 늦은 결과 차단, 하위 프로세스 종료, 설치된 ffmpeg의 합성 WAV 구간
변환이 포함됩니다. 실제 YouTube 네트워크 다운로드나 실곡 채보 정확도를 검증하는
테스트는 아닙니다. Docker 이미지 빌드는 별도 환경에서 확인해야 합니다.

## 의존성 출처

- yt-dlp 고정 릴리스: https://github.com/yt-dlp/yt-dlp/releases/tag/2026.11.23
- 공식 설치: https://github.com/yt-dlp/yt-dlp/wiki/Installation
- EJS·Node 22+ 요구: https://github.com/yt-dlp/yt-dlp/wiki/EJS

yt-dlp의 공식 `default` 의존성 그룹을 함께 설치해 호환 EJS 패키지를 받습니다.
실행 중 원격 EJS 코드나 추가 플러그인을 자동 설치하지 않습니다. 제공처 변경으로
다운로더가 깨질 수 있으므로 버전을 올릴 때 이미지 빌드와 실제 소스 접근 검증을
다시 수행하세요.
