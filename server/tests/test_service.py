import http.client
import json
from pathlib import Path
import shutil
import struct
import sys
import tempfile
import threading
import time
import unittest
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from service import (BoundedHTTPServer, Cancelled, JobManager, NativeProcessor,
                     ServiceError, make_handler, range_for_metadata, validate_request)

ORIGIN = "https://dev-jinchoel.github.io"
REQUEST = {"videoId": "ctAMLdnQUfI", "captureMode": "full"}


def create_wav(path, seconds=2):
    with wave.open(str(path), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(22050)
        audio.writeframes(struct.pack("<h", 500) * round(seconds * 22050))


class FixtureProcessor:
    def __call__(self, job):
        job.update("fetching", .2, "fixture")
        start = job.request.get("rangeStart", 0)
        duration = job.request.get("rangeEnd", 2) - start
        create_wav(job.directory / "audio.wav", duration)
        return {"videoId": job.request["videoId"], "title": "시험 음원", "duration": duration,
                "youtubeStart": start, "captureMode": job.request["captureMode"],
                "rangeStart": start, "rangeEnd": start + duration, "contentType": "audio/wav"}


def await_terminal(job, timeout=3):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if job.snapshot()["status"] in ("ready", "error", "cancelled"):
            return job.snapshot()
        time.sleep(.01)
    raise AssertionError("fixture job did not finish")


class ValidationTests(unittest.TestCase):
    def test_exact_video_id_no_arbitrary_url_or_shell_input(self):
        self.assertEqual(validate_request(REQUEST), REQUEST)
        for value in ("https://localhost:8080", "$(whoami)", "ctAMLdnQUfI;", "ctAMLdnQUfI\n", 123, None):
            with self.subTest(value=value), self.assertRaises(ServiceError):
                validate_request({"videoId": value})
        with self.assertRaises(ServiceError):
            validate_request({**REQUEST, "url": "http://127.0.0.1"})

    def test_range_is_finite_ordered_bounded_and_full_ignores_unused_range(self):
        self.assertEqual(validate_request({**REQUEST, "rangeStart": "old", "rangeEnd": None}), REQUEST)
        for start, end in ((True, 10), (float("nan"), 10), (0, float("inf")), (-1, 8), (10, 9), (0, .5), (0, 481), (7200, 7210)):
            with self.subTest(start=start, end=end), self.assertRaises(ServiceError):
                validate_request({**REQUEST, "captureMode": "range", "rangeStart": start, "rangeEnd": end})
        self.assertEqual(validate_request({**REQUEST, "captureMode": "range", "rangeStart": 45, "rangeEnd": 90})["rangeStart"], 45)

    def test_metadata_full_limit_range_and_access_restrictions(self):
        metadata = {"id": REQUEST["videoId"], "duration": 600, "availability": "public"}
        with self.assertRaisesRegex(ServiceError, "8분"):
            range_for_metadata(REQUEST, metadata)
        clip = {**REQUEST, "captureMode": "range", "rangeStart": 45, "rangeEnd": 90}
        self.assertEqual(range_for_metadata(clip, metadata), (45, 90))
        for change in ({"id": "other000000"}, {"is_live": True}, {"availability": "private"}, {"age_limit": 18}, {"_type": "playlist"}, {"duration": float("nan")}):
            with self.subTest(change=change), self.assertRaises(ServiceError):
                range_for_metadata(clip, {**metadata, **change})
        with self.assertRaises(ServiceError):
            range_for_metadata({**clip, "rangeEnd": 610}, metadata)


class ManagerTests(unittest.TestCase):
    def setUp(self):
        self.managers = []

    def tearDown(self):
        for manager in self.managers:
            manager.close()

    def manager(self, **kwargs):
        manager = JobManager(processor=kwargs.pop("processor", FixtureProcessor()), **kwargs)
        self.managers.append(manager)
        return manager

    def test_ready_result_and_per_job_token(self):
        manager = self.manager()
        job, token = manager.create(REQUEST, "one")
        data = await_terminal(job)
        self.assertEqual(data["status"], "ready")
        self.assertEqual(data["result"]["duration"], 2)
        self.assertIs(manager.authorize(job.job_id, token), job)
        with self.assertRaises(ServiceError) as wrong:
            manager.authorize(job.job_id, token + "x")
        self.assertEqual(wrong.exception.status, 404)
        self.assertNotIn(token, repr(job))
        manager.cancel(job)
        self.assertFalse(job.directory.exists())
        self.assertEqual(job.snapshot()["status"], "cancelled")

    def test_cancellation_during_processing_cannot_publish_late_result(self):
        started, release = threading.Event(), threading.Event()
        def slow(job):
            started.set()
            release.wait(2)
            return {"late": True}
        manager = self.manager(processor=slow)
        job, _ = manager.create(REQUEST, "one")
        self.assertTrue(started.wait(1))
        manager.cancel(job)
        release.set()
        manager.queue.join()
        self.assertEqual(job.snapshot()["status"], "cancelled")
        self.assertNotIn("result", job.snapshot())
        self.assertFalse(job.directory.exists())

    def test_retention_and_unknown_failure_do_not_leak_audio_or_internal_details(self):
        now = [1000.0]
        manager = self.manager(clock=lambda: now[0], ttl=5)
        job, token = manager.create(REQUEST, "one")
        await_terminal(job)
        now[0] += 6
        manager.cleanup()
        self.assertFalse(job.directory.exists())
        with self.assertRaises(ServiceError):
            manager.authorize(job.job_id, token)
        def failing(job):
            create_wav(job.directory / "audio.wav")
            raise RuntimeError("secret upstream token and /private/path")
        failed_manager = self.manager(processor=failing)
        failed, _ = failed_manager.create(REQUEST, "two")
        result = await_terminal(failed)
        failed_manager.queue.join()
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["code"], "PROCESSING_FAILED")
        self.assertNotIn("secret", json.dumps(result))
        self.assertFalse(failed.directory.exists())

    def test_queue_and_global_rate_limits_bound_anonymous_work(self):
        started, release = threading.Event(), threading.Event()
        def waiting(job):
            started.set()
            release.wait(2)
            raise Cancelled()
        manager = self.manager(processor=waiting, queue_size=1)
        manager.create(REQUEST, "one")
        self.assertTrue(started.wait(1))
        manager.create(REQUEST, "two")
        with self.assertRaises(ServiceError) as full:
            manager.create(REQUEST, "three")
        self.assertEqual(full.exception.code, "QUEUE_FULL")
        release.set()
        manager.queue.join()
        limited = self.manager(hourly_limit=1, global_hourly_limit=2)
        first, _ = limited.create(REQUEST, "one")
        await_terminal(first)
        with self.assertRaises(ServiceError) as per_peer:
            limited.create(REQUEST, "one")
        self.assertEqual(per_peer.exception.status, 429)
        limited.create(REQUEST, "two")
        with self.assertRaises(ServiceError) as global_limit:
            limited.create(REQUEST, "three")
        self.assertEqual(global_limit.exception.status, 429)

    def test_native_child_process_is_killed_on_cancel(self):
        native = NativeProcessor()
        def sleeper(job):
            native.run(job, [sys.executable, "-c", "import time; time.sleep(30)"], "sleep", 40)
            return {}
        manager = self.manager(processor=sleeper)
        job, _ = manager.create(REQUEST, "one")
        deadline = time.monotonic() + 2
        while job.process is None and time.monotonic() < deadline:
            time.sleep(.01)
        process = job.process
        self.assertIsNotNone(process)
        manager.cancel(job)
        manager.queue.join()
        self.assertIsNotNone(process.poll())
        self.assertEqual(job.snapshot()["status"], "cancelled")

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is unavailable")
    def test_real_ffmpeg_trims_requested_range_and_preserves_format(self):
        native = NativeProcessor()
        def convert(job):
            source = job.directory / "source.wav"
            create_wav(source, 4)
            duration = native.convert(job, source, .75, 2.25)
            return {"duration": duration, "youtubeStart": .75}
        manager = self.manager(processor=convert)
        job, _ = manager.create(REQUEST, "one")
        result = await_terminal(job)
        self.assertEqual(result["status"], "ready", result)
        self.assertAlmostEqual(result["result"]["duration"], 1.5, places=4)
        with wave.open(str(job.directory / "audio.wav"), "rb") as wav:
            self.assertEqual((wav.getnchannels(), wav.getframerate(), wav.getsampwidth()), (1, 22050, 2))
            self.assertEqual(wav.getnframes(), 33075)

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is unavailable")
    def test_full_song_uses_real_audio_end_not_rounded_video_metadata(self):
        native = NativeProcessor()
        def convert(job):
            source = job.directory / "source.wav"
            create_wav(source, 22.408)
            start, end = range_for_metadata(REQUEST, {"id": REQUEST["videoId"], "duration": 22})
            duration = native.convert(job, source, start, end, full=True)
            return {"duration": duration}
        manager = self.manager(processor=convert)
        job, _ = manager.create(REQUEST, "one")
        result = await_terminal(job)
        self.assertEqual(result["status"], "ready", result)
        self.assertAlmostEqual(result["result"]["duration"], 22.408, places=4)

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is unavailable")
    def test_full_song_over_limit_is_rejected_without_publishing_truncated_audio(self):
        native = NativeProcessor()
        def convert(job):
            source = job.directory / "source.wav"
            create_wav(source, 480.2)
            start, end = range_for_metadata(REQUEST, {"id": REQUEST["videoId"], "duration": 480})
            return {"duration": native.convert(job, source, start, end, full=True)}
        manager = self.manager(processor=convert)
        job, _ = manager.create(REQUEST, "one")
        result = await_terminal(job)
        manager.queue.join()
        self.assertEqual(result["status"], "error", result)
        self.assertEqual(result["code"], "TOO_LONG")
        self.assertFalse(job.directory.exists())


class HTTPTests(unittest.TestCase):
    def setUp(self):
        self.manager = JobManager(processor=FixtureProcessor())
        self.server = BoundedHTTPServer(("127.0.0.1", 0), make_handler(self.manager, (ORIGIN,)))
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": .02}, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.manager.close()

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        result = (response.status, dict(response.getheaders()), response.read())
        connection.close()
        return result

    def test_health_and_exact_cors(self):
        status, headers, raw = self.request("GET", "/health")
        self.assertEqual((status, json.loads(raw)["protocol"]), (200, 1))
        status, headers, _ = self.request("OPTIONS", "/v1/jobs", headers={"Origin": ORIGIN})
        self.assertEqual(status, 204)
        self.assertEqual(headers["Access-Control-Allow-Origin"], ORIGIN)
        for origin in ("null", ORIGIN + ".evil.example", "https://other.example"):
            status, headers, _ = self.request("POST", "/v1/jobs", json.dumps(REQUEST), {"Origin": origin, "Content-Type": "application/json"})
            self.assertEqual(status, 403)
            self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertEqual(len(self.manager.jobs), 0)

    def test_full_http_round_trip_requires_token_and_cleanup_removes_download(self):
        headers = {"Origin": ORIGIN, "Content-Type": "application/json"}
        status, _, raw = self.request("POST", "/v1/jobs", json.dumps(REQUEST), headers)
        self.assertEqual(status, 202)
        created = json.loads(raw)
        path = "/v1/jobs/" + created["jobId"]
        job = self.manager.jobs[created["jobId"]]
        await_terminal(job)
        self.assertEqual(self.request("GET", path, headers={"Origin": ORIGIN})[0], 404)
        headers["Authorization"] = "Bearer " + created["token"]
        status, _, raw = self.request("GET", path, headers=headers)
        self.assertEqual(json.loads(raw)["status"], "ready")
        status, response_headers, audio = self.request("GET", path + "/audio", headers=headers)
        self.assertEqual((status, response_headers["Content-Type"]), (200, "audio/wav"))
        self.assertEqual(audio[:4], b"RIFF")
        self.assertEqual(response_headers["Cache-Control"], "no-store")
        self.assertEqual(self.request("DELETE", path, headers=headers)[0], 200)
        self.assertEqual(self.request("GET", path + "/audio", headers=headers)[0], 409)
        self.assertFalse(job.directory.exists())

    def test_bad_json_oversize_and_extra_url_are_rejected_before_work(self):
        headers = {"Origin": ORIGIN, "Content-Type": "application/json"}
        for body, expected in (("{broken", 400), ("x" * 4097, 413), (json.dumps({**REQUEST, "url": "http://127.0.0.1"}), 400)):
            with self.subTest(expected=expected):
                self.assertEqual(self.request("POST", "/v1/jobs", body, headers)[0], expected)
        self.assertEqual(len(self.manager.jobs), 0)


if __name__ == "__main__":
    unittest.main()
