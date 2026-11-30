"""Bounded, temporary YouTube audio preparation service (stdlib HTTP API).

The browser still performs bass pitch analysis. This service does not claim
instrument separation or transcription, and never uses viewer cookies.
"""
from __future__ import annotations

import hashlib
import hmac
import importlib.util
import json
import logging
import math
import os
from pathlib import Path
import queue
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import wave
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

LOG = logging.getLogger("bass-link-service")
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}\Z")
JOB_PATH = re.compile(r"/v1/jobs/([a-f0-9]{32})(/audio)?\Z")
MAX_DURATION = 480.0
MAX_SOURCE_DURATION = 7200.0
MAX_SOURCE_BYTES = 80 * 1024 * 1024
MAX_WAV_BYTES = 25 * 1024 * 1024
MAX_JOB_BYTES = 128 * 1024 * 1024
MAX_LOG_BYTES = 4 * 1024 * 1024
TERMINAL = frozenset(("ready", "error", "cancelled"))


class ServiceError(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


class Cancelled(Exception):
    pass


def finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def validate_request(data):
    if not isinstance(data, dict) or set(data) - {"videoId", "captureMode", "rangeStart", "rangeEnd"}:
        raise ServiceError("INVALID_REQUEST", "지원하는 영상과 구간 설정만 보내 주세요.")
    video_id = data.get("videoId")
    if not isinstance(video_id, str) or not VIDEO_ID.fullmatch(video_id):
        raise ServiceError("INVALID_VIDEO", "유튜브 동영상 한 곡의 링크를 입력해 주세요.")
    mode = data.get("captureMode", "full")
    if mode not in ("full", "range"):
        raise ServiceError("INVALID_RANGE", "전체 곡 또는 부분 구간을 선택해 주세요.")
    if mode == "full":
        return {"videoId": video_id, "captureMode": mode}
    start, end = data.get("rangeStart"), data.get("rangeEnd")
    if not finite_number(start) or not finite_number(end) or start < 0 or end > MAX_SOURCE_DURATION:
        raise ServiceError("INVALID_RANGE", "시작·끝 시간을 올바르게 입력해 주세요.")
    if not 1 <= end - start <= MAX_DURATION:
        raise ServiceError("INVALID_RANGE", "분석 구간은 1초부터 8분까지 정할 수 있어요.")
    return {"videoId": video_id, "captureMode": mode, "rangeStart": float(start), "rangeEnd": float(end)}


def range_for_metadata(request, metadata):
    if metadata.get("id") != request["videoId"] or metadata.get("_type", "video") != "video":
        raise ServiceError("SOURCE_UNAVAILABLE", "요청한 한 곡의 영상을 확인하지 못했어요.")
    if metadata.get("is_live") or metadata.get("live_status") in ("is_live", "is_upcoming", "post_live"):
        raise ServiceError("LIVE_UNSUPPORTED", "길이가 정해진 공개 영상을 사용해 주세요. 실시간 방송은 지원하지 않아요.")
    age_limit = metadata.get("age_limit") or 0
    if (finite_number(age_limit) and age_limit >= 18) or metadata.get("availability") not in (None, "public", "unlisted"):
        raise ServiceError("SOURCE_UNAVAILABLE", "로그인이나 별도 접근 권한이 필요 없는 공개 영상을 사용해 주세요.")
    duration = metadata.get("duration")
    if not finite_number(duration) or not 1 <= duration <= MAX_SOURCE_DURATION:
        raise ServiceError("SOURCE_DURATION", "영상 길이를 확인하지 못했거나 지원하는 원본 길이(2시간)를 넘었어요.")
    start = request.get("rangeStart", 0.0)
    end = request.get("rangeEnd", float(duration))
    if end > duration + 0.001:
        raise ServiceError("INVALID_RANGE", "끝 시간이 영상 길이보다 길어요. 구간을 다시 정해 주세요.")
    # Video metadata commonly rounds seconds. The decoded WAV, rather than this
    # estimate, enforces the exact full-song duration in NativeProcessor.convert.
    limit = MAX_DURATION + 1 if request["captureMode"] == "full" else MAX_DURATION
    if end - start > limit:
        raise ServiceError("TOO_LONG", "전체 영상이 8분보다 길어요. 일부분만 만들기로 구간을 정해 주세요.")
    return float(start), min(float(end), float(duration))


@dataclass
class Job:
    job_id: str
    token_hash: bytes
    request: dict
    directory: Path
    created: float
    status: str = "queued"
    progress: float = 0.0
    message: str = "분석할 음원을 준비하는 순서를 기다리고 있어요."
    code: str | None = None
    result: dict | None = None
    finished: float | None = None
    process: subprocess.Popen | None = None
    cancel_event: threading.Event = field(default_factory=threading.Event)
    lock: threading.RLock = field(default_factory=threading.RLock)

    def update(self, status, progress, message):
        with self.lock:
            if self.cancel_event.is_set():
                raise Cancelled()
            self.status, self.progress, self.message = status, progress, message

    def snapshot(self):
        with self.lock:
            data = {"jobId": self.job_id, "status": self.status, "progress": self.progress, "message": self.message}
            if self.result is not None:
                data["result"] = dict(self.result)
            if self.code:
                data["code"] = self.code
            return data


def stop_process(process):
    if process is None or process.poll() is not None:
        return
    try:
        if os.name == "posix":
            os.killpg(process.pid, signal.SIGTERM)
        else:
            process.terminate()
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            if os.name == "posix":
                os.killpg(process.pid, signal.SIGKILL)
            else:
                process.kill()
            process.wait(timeout=2)
    except (ProcessLookupError, PermissionError):
        pass


def file_sizes(directory):
    """A downloader may rename/remove fragments between directory and stat calls."""
    sizes = {}
    try:
        paths = list(directory.iterdir())
    except FileNotFoundError:
        return sizes
    for path in paths:
        try:
            if path.is_file():
                sizes[path.name] = path.stat().st_size
        except FileNotFoundError:
            continue
    return sizes


class NativeProcessor:
    """yt-dlp obtains a public audio file; ffmpeg trims a local file only."""

    def dependencies_available(self):
        return bool(importlib.util.find_spec("yt_dlp") and shutil.which("node") and shutil.which("ffmpeg"))

    def downloader_command(self, video_id):
        return [sys.executable, "-m", "yt_dlp", "--ignore-config", "--no-plugin-dirs", "--no-playlist",
                "--no-progress", "--no-warnings", "--no-geo-bypass", "--socket-timeout", "15",
                "--retries", "0", "--fragment-retries", "0", "--extractor-retries", "0",
                "--js-runtimes", "node", "--use-extractors", "youtube", "--no-cache-dir",
                "-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio"]

    def run(self, job, command, name, timeout):
        if job.cancel_event.is_set():
            raise Cancelled()
        stdout_path, stderr_path = job.directory / (name + ".out"), job.directory / (name + ".err")
        with stdout_path.open("wb") as out, stderr_path.open("wb") as err:
            with job.lock:
                if job.cancel_event.is_set():
                    raise Cancelled()
                process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                                           cwd=job.directory, start_new_session=(os.name == "posix"))
                job.process = process
            deadline = time.monotonic() + timeout
            try:
                while process.poll() is None:
                    if job.cancel_event.wait(0.1):
                        raise Cancelled()
                    if time.monotonic() > deadline:
                        raise ServiceError("SOURCE_TIMEOUT", "음원 준비 시간이 길어져 중단했어요. 더 짧은 공개 영상이나 음원 파일을 사용해 주세요.", 504)
                    sizes = file_sizes(job.directory)
                    if (sum(sizes.values()) > MAX_JOB_BYTES
                            or any(sizes.get(p.name, 0) > MAX_LOG_BYTES for p in (stdout_path, stderr_path))
                            or any(size > MAX_SOURCE_BYTES for name, size in sizes.items() if name.startswith("source."))):
                        raise ServiceError("SOURCE_TOO_LARGE", "음원 크기가 처리 한도를 넘었어요. 더 짧은 영상을 선택해 주세요.", 413)
                if job.cancel_event.is_set():
                    raise Cancelled()
                if process.returncode:
                    # Do not expose upstream URLs, headers, file paths, or challenge output.
                    raise ServiceError("SOURCE_UNAVAILABLE", "이 영상의 음원을 서버에서 받을 수 없어요. 로그인·접근 제한 또는 제공처의 차단이 있을 수 있어요. 다른 공개 영상이나 음원 파일을 사용해 주세요.", 422)
                if stdout_path.stat().st_size > MAX_LOG_BYTES or stderr_path.stat().st_size > MAX_LOG_BYTES:
                    raise ServiceError("SOURCE_TOO_LARGE", "영상 응답이 처리 한도를 넘었어요.", 413)
                return stdout_path.read_bytes()
            finally:
                stop_process(process)
                with job.lock:
                    if job.process is process:
                        job.process = None
                stdout_path.unlink(missing_ok=True)
                stderr_path.unlink(missing_ok=True)

    def convert(self, job, source, start, end, full=False):
        destination = job.directory / "audio.wav"
        # Full songs run to the real file end. The extra second makes an overlong
        # file detectable while keeping output and processing bounded.
        requested_length = MAX_DURATION + 1 if full else end-start
        command = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                   "-protocol_whitelist", "file,pipe", "-i", str(source), "-ss", str(start),
                   "-t", str(requested_length), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "22050",
                   "-c:a", "pcm_s16le", "-threads", "1", "-f", "wav", str(destination)]
        self.run(job, command, "convert", 90)
        if not destination.is_file() or destination.stat().st_size > MAX_WAV_BYTES:
            raise ServiceError("INVALID_AUDIO", "준비된 음원을 읽지 못했어요.", 422)
        with wave.open(str(destination), "rb") as audio:
            if audio.getnchannels() != 1 or audio.getsampwidth() != 2 or audio.getframerate() != 22050:
                raise ServiceError("INVALID_AUDIO", "음원 형식을 변환하지 못했어요.", 422)
            duration = audio.getnframes() / audio.getframerate()
        if duration > MAX_DURATION:
            raise ServiceError("TOO_LONG", "실제 음원 길이가 8분을 넘어요. 일부분만 만들기로 구간을 정해 주세요.", 422)
        if duration < 1 or (not full and abs(duration - (end-start)) > 0.05):
            raise ServiceError("INCOMPLETE_AUDIO", "요청한 구간을 끝까지 받지 못했어요. 부분 음원을 전체 결과로 사용하지 않았어요.", 422)
        return duration

    def __call__(self, job):
        video_id = job.request["videoId"]
        url = "https://www.youtube.com/watch?v=" + video_id
        command = self.downloader_command(video_id)
        job.update("fetching", 0.05, "영상 정보를 확인하고 있어요. 재생하거나 소리를 공유할 필요는 없어요.")
        payload = self.run(job, command + ["--skip-download", "--dump-single-json", url], "metadata", 75)
        try:
            metadata = json.loads(payload)
        except (ValueError, UnicodeDecodeError):
            raise ServiceError("SOURCE_UNAVAILABLE", "영상 정보를 읽지 못했어요.", 422)
        if not isinstance(metadata, dict):
            raise ServiceError("SOURCE_UNAVAILABLE", "영상 정보를 읽지 못했어요.", 422)
        start, end = range_for_metadata(job.request, metadata)
        job.update("fetching", 0.18, "서버에서 분석할 음원을 준비하고 있어요. 곡을 틀어 둘 필요는 없어요.")
        self.run(job, command + ["--no-part", "--no-continue", "--concurrent-fragments", "1",
                 "--max-filesize", str(MAX_SOURCE_BYTES), "-o", "source.%(ext)s", url], "download", 300)
        sources = [p for p in job.directory.glob("source.*") if p.is_file() and not p.is_symlink()]
        if len(sources) != 1 or not 0 < sources[0].stat().st_size <= MAX_SOURCE_BYTES:
            raise ServiceError("SOURCE_TOO_LARGE", "오디오 파일을 받지 못했거나 크기 한도(80 MB)를 넘었어요.", 413)
        job.update("converting", 0.8, "선택한 구간을 분석 가능한 소리로 변환하고 있어요.")
        duration = self.convert(job, sources[0], start, end, full=job.request["captureMode"] == "full")
        sources[0].unlink(missing_ok=True)
        title = str(metadata.get("title") or "내 베이스 연습곡")[:160]
        return {"videoId": video_id, "title": title, "duration": duration,
                "youtubeStart": start, "captureMode": job.request["captureMode"],
                "rangeStart": start, "rangeEnd": start + duration, "contentType": "audio/wav"}


class JobManager:
    def __init__(self, root=None, processor=None, max_jobs=12, queue_size=4,
                 hourly_limit=8, global_hourly_limit=30, ttl=1200, clock=time.monotonic):
        self.root = Path(root or tempfile.mkdtemp(prefix="bass-link-"))
        self.root.mkdir(parents=True, exist_ok=True)
        self.processor = processor or NativeProcessor()
        self.max_jobs, self.hourly_limit, self.global_hourly_limit, self.ttl = max_jobs, hourly_limit, global_hourly_limit, ttl
        self.clock, self.jobs, self.rates = clock, {}, {}
        self.global_requests = []
        self.lock = threading.RLock()
        self.queue = queue.Queue(maxsize=queue_size)
        self.stopping = threading.Event()
        self.worker = threading.Thread(target=self._work, name="audio-worker", daemon=True)
        self.janitor = threading.Thread(target=self._cleanup_loop, name="audio-cleanup", daemon=True)
        self.worker.start()
        self.janitor.start()

    def create(self, request, peer):
        request = validate_request(request)
        self.cleanup()
        now = self.clock()
        with self.lock:
            recent = [t for t in self.rates.get(peer, []) if now - t < 3600]
            self.global_requests = [t for t in self.global_requests if now-t < 3600]
            if len(recent) >= self.hourly_limit or len(self.global_requests) >= self.global_hourly_limit:
                raise ServiceError("RATE_LIMITED", "서버의 시간당 요청 한도에 도달했어요. 잠시 후 다시 시도해 주세요.", 429)
            if len(self.jobs) >= self.max_jobs or self.queue.full():
                raise ServiceError("QUEUE_FULL", "분석 대기열이 가득 찼어요. 잠시 후 다시 시도해 주세요.", 503)
            job_id, token = secrets.token_hex(16), secrets.token_urlsafe(32)
            directory = self.root / job_id
            directory.mkdir(mode=0o700)
            job = Job(job_id, hashlib.sha256(token.encode()).digest(), request, directory, now)
            self.jobs[job_id] = job
            try:
                self.queue.put_nowait(job)
            except queue.Full:
                self.jobs.pop(job_id, None)
                shutil.rmtree(directory, ignore_errors=True)
                raise ServiceError("QUEUE_FULL", "분석 대기열이 가득 찼어요. 잠시 후 다시 시도해 주세요.", 503)
            self.rates[peer] = recent + [now]
            self.global_requests.append(now)
        return job, token

    def authorize(self, job_id, token):
        self.cleanup()
        with self.lock:
            job = self.jobs.get(job_id)
            digest = hashlib.sha256(token.encode()).digest()
            if job is None or not hmac.compare_digest(job.token_hash, digest):
                raise ServiceError("NOT_FOUND", "이 작업을 찾지 못했거나 보관 시간이 지났어요.", 404)
            return job

    def cancel(self, job):
        with job.lock:
            job.cancel_event.set()
            job.status, job.progress, job.message = "cancelled", 0, "음원 준비를 취소했어요."
            job.result = None
            job.finished = self.clock()
            process = job.process
        stop_process(process)
        # The worker may still unwind open files; it also removes this directory.
        shutil.rmtree(job.directory, ignore_errors=True)

    def _work(self):
        while not self.stopping.is_set():
            try:
                job = self.queue.get(timeout=0.25)
            except queue.Empty:
                continue
            try:
                if job.cancel_event.is_set():
                    continue
                result = self.processor(job)
                with job.lock:
                    if job.cancel_event.is_set():
                        raise Cancelled()
                    job.result, job.status, job.progress = result, "ready", 1.0
                    job.message = "음원 준비가 끝났어요. 이제 기기에서 타브를 분석해요."
                    job.finished = self.clock()
            except Cancelled:
                self.cancel(job)
            except Exception as error:
                with job.lock:
                    if not job.cancel_event.is_set():
                        job.status, job.progress = "error", 0
                        job.code = error.code if isinstance(error, ServiceError) else "PROCESSING_FAILED"
                        job.message = error.message if isinstance(error, ServiceError) else "음원을 준비하지 못했어요. 다른 공개 영상이나 음원 파일을 사용해 주세요."
                        job.finished = self.clock()
                LOG.warning("audio job failed: %s", error.code if isinstance(error, ServiceError) else type(error).__name__)
            finally:
                if job.status != "ready":
                    shutil.rmtree(job.directory, ignore_errors=True)
                self.queue.task_done()

    def cleanup(self):
        now = self.clock()
        with self.lock:
            expired = [job for job in self.jobs.values() if now-(job.finished if job.finished is not None else job.created) > self.ttl]
            for job in expired:
                self.jobs.pop(job.job_id, None)
            self.rates = {peer: [t for t in times if now-t < 3600] for peer, times in self.rates.items() if any(now-t < 3600 for t in times)}
        for job in expired:
            self.cancel(job)

    def _cleanup_loop(self):
        while not self.stopping.wait(30):
            self.cleanup()

    def close(self):
        self.stopping.set()
        with self.lock:
            jobs = list(self.jobs.values())
        for job in jobs:
            self.cancel(job)
        self.worker.join(timeout=5)
        self.janitor.join(timeout=1)
        shutil.rmtree(self.root, ignore_errors=True)


class BoundedHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 16

    def __init__(self, address, handler):
        self.slots = threading.BoundedSemaphore(16)
        super().__init__(address, handler)

    def process_request(self, request, address):
        if not self.slots.acquire(blocking=False):
            try:
                request.sendall(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.slots.release()


def make_handler(manager, allowed_origins):
    allowed_origins = frozenset(allowed_origins)

    class Handler(BaseHTTPRequestHandler):
        server_version = "BassLink/1"
        sys_version = ""

        def setup(self):
            super().setup()
            self.connection.settimeout(15)

        def log_message(self, *args):
            # Avoid logging job URLs or bearer credentials.
            pass

        def cors_origin(self):
            return self.headers.get("Origin") if self.headers.get("Origin") in allowed_origins else None

        def common_headers(self):
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Vary", "Origin")
            if self.cors_origin():
                self.send_header("Access-Control-Allow-Origin", self.cors_origin())

        def respond(self, status, data):
            payload = json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8")
            self.send_response(status)
            self.common_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            if status == 429:
                self.send_header("Retry-After", "3600")
            self.end_headers()
            self.wfile.write(payload)

        def error(self, error):
            self.respond(error.status, {"error": {"code": error.code, "message": error.message}})

        def guard_origin(self):
            if not self.cors_origin():
                raise ServiceError("ORIGIN_DENIED", "이 사이트에서는 해당 분석 서버를 사용할 수 없어요.", 403)

        def job(self, match):
            header = self.headers.get("Authorization", "")
            if not header.startswith("Bearer ") or len(header) > 100:
                raise ServiceError("NOT_FOUND", "이 작업을 찾지 못했거나 보관 시간이 지났어요.", 404)
            return manager.authorize(match.group(1), header[7:])

        def do_OPTIONS(self):
            try:
                self.guard_origin()
                path = urlsplit(self.path)
                if path.query or not (path.path in ("/health", "/v1/jobs") or JOB_PATH.fullmatch(path.path)):
                    raise ServiceError("NOT_FOUND", "요청한 기능을 찾지 못했어요.", 404)
                self.send_response(204)
                self.common_headers()
                self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
                self.send_header("Access-Control-Max-Age", "300")
                self.send_header("Content-Length", "0")
                self.end_headers()
            except ServiceError as error:
                self.error(error)

        def do_GET(self):
            try:
                path = urlsplit(self.path)
                if path.path == "/health" and not path.query:
                    self.respond(200, {"status": "ok", "protocol": 1, "maxDuration": MAX_DURATION})
                    return
                self.guard_origin()
                match = JOB_PATH.fullmatch(path.path) if not path.query else None
                if not match:
                    raise ServiceError("NOT_FOUND", "요청한 작업을 찾지 못했어요.", 404)
                job = self.job(match)
                if not match.group(2):
                    self.respond(200, job.snapshot())
                    return
                with job.lock:
                    if job.status != "ready" or job.cancel_event.is_set():
                        raise ServiceError("NOT_READY", "아직 음원 준비가 끝나지 않았어요.", 409)
                    try:
                        audio = (job.directory / "audio.wav").open("rb")
                    except FileNotFoundError:
                        raise ServiceError("NOT_FOUND", "음원 보관 시간이 지났어요.", 404)
                with audio:
                    size = os.fstat(audio.fileno()).st_size
                    self.send_response(200)
                    self.common_headers()
                    self.send_header("Content-Type", "audio/wav")
                    self.send_header("Content-Length", str(size))
                    self.send_header("Content-Disposition", 'attachment; filename="bass-source.wav"')
                    self.end_headers()
                    while not job.cancel_event.is_set():
                        chunk = audio.read(64 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
            except ServiceError as error:
                self.error(error)
            except (BrokenPipeError, ConnectionResetError, socket.timeout):
                pass

        def do_POST(self):
            try:
                self.guard_origin()
                if self.path != "/v1/jobs":
                    raise ServiceError("NOT_FOUND", "요청한 기능을 찾지 못했어요.", 404)
                if self.headers.get_content_type() != "application/json" or self.headers.get("Transfer-Encoding"):
                    raise ServiceError("INVALID_REQUEST", "JSON 형식의 요청을 보내 주세요.", 415)
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    length = 0
                if not 1 <= length <= 4096:
                    raise ServiceError("INVALID_REQUEST", "요청 크기가 올바르지 않아요.", 413)
                raw = self.rfile.read(length)
                if len(raw) != length:
                    raise ServiceError("INVALID_REQUEST", "요청을 끝까지 받지 못했어요.")
                try:
                    data = json.loads(raw)
                except (ValueError, UnicodeDecodeError):
                    raise ServiceError("INVALID_REQUEST", "요청 내용을 읽지 못했어요.")
                job, token = manager.create(data, self.client_address[0])
                self.respond(202, {"jobId": job.job_id, "token": token, "status": "queued"})
            except ServiceError as error:
                self.error(error)
            except (BrokenPipeError, ConnectionResetError, socket.timeout):
                pass

        def do_DELETE(self):
            try:
                self.guard_origin()
                match = JOB_PATH.fullmatch(self.path)
                if not match or match.group(2):
                    raise ServiceError("NOT_FOUND", "요청한 작업을 찾지 못했어요.", 404)
                job = self.job(match)
                manager.cancel(job)
                self.respond(200, job.snapshot())
            except ServiceError as error:
                self.error(error)
            except (BrokenPipeError, ConnectionResetError, socket.timeout):
                pass

    return Handler


def allowed_origins_from_environment():
    origins = tuple(item.strip() for item in os.getenv("BASS_ALLOWED_ORIGINS", "https://dev-jinchoel.github.io").split(",") if item.strip())
    if not origins:
        raise ValueError("BASS_ALLOWED_ORIGINS must contain at least one exact origin")
    for origin in origins:
        parsed = urlsplit(origin)
        if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.path or parsed.query or parsed.fragment or parsed.username or parsed.password or "*" in origin:
            raise ValueError("BASS_ALLOWED_ORIGINS contains an invalid origin")
    return origins


def main():
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    processor = NativeProcessor()
    if not processor.dependencies_available():
        raise SystemExit("Install pinned requirements, ffmpeg and Node.js 22+ before starting the service.")
    manager = JobManager(processor=processor)
    server = BoundedHTTPServer(("0.0.0.0", int(os.getenv("PORT", "8080"))), make_handler(manager, allowed_origins_from_environment()))
    def shutdown_signal(_signum, _frame):
        # shutdown() must run outside the serve_forever thread.
        threading.Thread(target=server.shutdown, daemon=True).start()
    signal.signal(signal.SIGTERM, shutdown_signal)
    LOG.info("Bass link-audio service started")
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        manager.close()


if __name__ == "__main__":
    main()
