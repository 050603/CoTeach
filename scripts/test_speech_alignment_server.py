from __future__ import annotations

import concurrent.futures
from functools import partial
import http.client
import importlib.util
import json
import multiprocessing
import os
from pathlib import Path
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import Mock, patch


SPEC = importlib.util.spec_from_file_location(
    "speech_alignment_server",
    Path(__file__).with_name("speech-alignment-server.py"),
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)

SETUP_SPEC = importlib.util.spec_from_file_location(
    "setup_speech_alignment",
    Path(__file__).with_name("setup-speech-alignment.py"),
)
assert SETUP_SPEC and SETUP_SPEC.loader
SETUP = importlib.util.module_from_spec(SETUP_SPEC)
SETUP_SPEC.loader.exec_module(SETUP)


def fixture_model_worker(connection, *, entered=None, release=None, crash_once=None):
    if crash_once is not None and not crash_once.is_set():
        crash_once.set()
        return

    def load():
        def decode(audio_path):
            assert audio_path.is_absolute() and audio_path.resolve() == audio_path
            return ("waveform", MODULE.SAMPLE_RATE,
                    MODULE.MAX_AUDIO_SECONDS + 1 if audio_path.read_bytes() == b"too-long" else 1.2)

        def align(audio, text, language):
            assert audio == ("waveform", MODULE.SAMPLE_RATE) and language == "Chinese"
            if entered is not None:
                entered.set()
                assert release.wait(timeout=5)
            if text == "字":
                return [{"text": "字", "start_time": 0, "end_time": 0.1}]
            if text == "时间戳":
                return [{"text": "时间戳", "start_time": 1.0, "end_time": 0.2}]
            assert text == "😀 ＡＩ，Agent 能做什么？"
            return [
                {"text": "ＡＩ", "start_time": 0.12, "end_time": 0.4},
                {"text": "Agent", "start_time": 0.45, "end_time": 0.91},
                {"text": "能", "start_time": 0.92, "end_time": 1.1},
            ]

        return align, decode, "cpu"

    MODULE.serve_model(connection, load)


class SpeechAlignmentSetupTests(unittest.TestCase):
    def test_unsupported_python_never_creates_environment_or_installs(self):
        with tempfile.TemporaryDirectory() as temporary:
            runtime = Path(temporary, "runtime")
            for version in [(3, 10), (3, 12), (3, 14)]:
                with self.subTest(version=version), \
                        patch.object(SETUP, "RUNTIME_ROOT", runtime), \
                        patch.object(SETUP.sys, "version_info", version), \
                        patch.object(SETUP.subprocess, "run") as run:
                    with self.assertRaisesRegex(RuntimeError, "require Python 3.13"):
                        SETUP.install_runtime()
                    self.assertFalse(runtime.exists())
                    run.assert_not_called()

    def test_supported_python_creates_environment_before_installing(self):
        with tempfile.TemporaryDirectory() as temporary:
            runtime = Path(temporary, "runtime")
            venv = runtime / "speech-alignment-venv"
            with patch.object(SETUP, "RUNTIME_ROOT", runtime), \
                    patch.object(SETUP, "VENV_ROOT", venv), \
                    patch.object(SETUP.sys, "version_info", (3, 13)), \
                    patch.object(SETUP.subprocess, "run") as run:
                self.assertEqual(SETUP.install_runtime(), venv / "bin/python")
                self.assertTrue(runtime.is_dir())
                self.assertEqual(run.call_args_list[0].args[0][1:3], ["-m", "venv"])
                self.assertEqual(len(run.call_args_list), 3)
                self.assertTrue(all(call.args[0][1:4] == ["-m", "pip", "install"]
                                    for call in run.call_args_list[1:]))

    def test_incompatible_existing_environment_is_not_overwritten_or_installed(self):
        with tempfile.TemporaryDirectory() as temporary:
            runtime = Path(temporary, "runtime")
            venv = runtime / "speech-alignment-venv"
            python = venv / "bin/python"
            python.parent.mkdir(parents=True)
            python.write_text("existing interpreter")
            with patch.object(SETUP, "RUNTIME_ROOT", runtime), \
                    patch.object(SETUP, "VENV_ROOT", venv), \
                    patch.object(SETUP.sys, "version_info", (3, 13)), \
                    patch.object(SETUP.subprocess, "run", return_value=Mock(returncode=1)) as run:
                with self.assertRaisesRegex(RuntimeError, "existing.*Python 3.13"):
                    SETUP.install_runtime()
                run.assert_called_once()
                self.assertEqual(python.read_text(), "existing interpreter")

    def test_matching_existing_environment_is_reused(self):
        with tempfile.TemporaryDirectory() as temporary:
            runtime = Path(temporary, "runtime")
            venv = runtime / "speech-alignment-venv"
            python = venv / "bin/python"
            python.parent.mkdir(parents=True)
            python.write_text("existing interpreter")
            with patch.object(SETUP, "RUNTIME_ROOT", runtime), \
                    patch.object(SETUP, "VENV_ROOT", venv), \
                    patch.object(SETUP.sys, "version_info", (3, 13)), \
                    patch.object(SETUP.subprocess, "run", return_value=Mock(returncode=0)) as run:
                self.assertEqual(SETUP.install_runtime(), python)
                self.assertEqual(len(run.call_args_list), 3)
                self.assertTrue(all(call.args[0][1:3] != ["-m", "venv"]
                                    for call in run.call_args_list))
                self.assertEqual(python.read_text(), "existing interpreter")


class SpeechAlignmentServerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.audio_path = Path(self.temporary.name, "narration.wav")
        self.audio_path.write_bytes(b"RIFF-test-audio")
        self.runtime = MODULE.AlignmentRuntime(fixture_model_worker)
        self.server = MODULE.create_server(self.runtime, port=0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.temporary.cleanup()

    def request(self, method, path, payload=None, *, raw=None, headers=None):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        body = raw if raw is not None else json.dumps(payload) if payload is not None else None
        connection.request(method, path, body=body, headers=headers or {"Content-Type": "application/json"})
        response = connection.getresponse()
        result = response.status, json.loads(response.read())
        connection.close()
        return result

    def valid_payload(self, **changes):
        return {
            "audioPath": str(self.audio_path),
            "text": "😀 ＡＩ，Agent 能做什么？",
            "language": "Chinese",
            **changes,
        }

    def test_health_reports_pinned_engine_without_loading_the_model(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        status, body = self.request("GET", "/health/live")
        self.assertEqual(status, 200)
        self.assertEqual(body, {
            "status": "ok",
            "model": MODULE.MODEL_ID,
            "revision": MODULE.MODEL_REVISION,
            "version": MODULE.ALIGNMENT_VERSION,
            "device": None,
        })
        self.assertIsNone(self.runtime.worker)

    def test_align_returns_milliseconds_and_utf16_source_ranges(self):
        status, body = self.request("POST", "/align", self.valid_payload())
        self.assertEqual(status, 200)
        self.assertEqual(body["device"], "cpu")
        self.assertEqual(body["durationMs"], 1200)
        self.assertEqual(body["spans"], [
            {"text": "ＡＩ", "startChar": 3, "endChar": 5, "startMs": 120, "endMs": 400},
            {"text": "Agent", "startChar": 6, "endChar": 11, "startMs": 450, "endMs": 910},
            {"text": "能", "startChar": 12, "endChar": 13, "startMs": 920, "endMs": 1100},
        ])
        self.assertEqual(self.request("GET", "/health/live")[1]["device"], "cpu")

    def test_reuses_then_reaps_worker_after_idle_and_reloads_on_next_request(self):
        self.assertEqual(self.request("POST", "/align", self.valid_payload())[0], 200)
        first_worker = self.runtime.worker
        self.assertEqual(self.request("POST", "/align", self.valid_payload())[0], 200)
        self.assertIs(self.runtime.worker, first_worker)
        self.runtime.idle_seconds = 0.05
        deadline = time.monotonic() + 2
        while self.runtime.worker is not None and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertIsNone(self.runtime.worker)
        with self.assertRaisesRegex(ValueError, "process object is closed"):
            first_worker.is_alive()
        self.assertIsNone(self.request("GET", "/health/live")[1]["device"])
        self.assertEqual(self.request("POST", "/align", self.valid_payload())[0], 200)
        self.assertIsNot(self.runtime.worker, first_worker)

    def test_failed_worker_returns_retryable_response_and_the_next_request_recovers(self):
        crashed = self.runtime.context.Event()
        self.runtime.worker_target = partial(fixture_model_worker, crash_once=crashed)
        self.assertEqual(self.request("POST", "/align", self.valid_payload()), (500, {"error": "ALIGNMENT_FAILED"}))
        self.assertIsNone(self.runtime.worker)
        self.assertEqual(self.request("POST", "/align", self.valid_payload())[0], 200)

    def test_rejects_invalid_payload_without_echoing_private_values(self):
        invalid = [
            None,
            {},
            {"audioPath": str(self.audio_path), "text": "内容", "language": "Thai"},
            self.valid_payload(audioPath="relative.wav"),
            self.valid_payload(audioPath=str(Path(self.temporary.name, "missing.wav"))),
            self.valid_payload(text=""),
            {**self.valid_payload(), "extra": "secret"},
        ]
        for payload in invalid:
            with self.subTest(payload=payload):
                status, body = self.request("POST", "/align", payload)
                self.assertEqual(status, 400)
                self.assertNotIn("secret", json.dumps(body))
        self.assertIsNone(self.runtime.worker)

    def test_rejects_invalid_body_and_unknown_path(self):
        self.assertEqual(self.request("POST", "/align", raw="not-json")[0], 400)
        self.assertEqual(self.request("POST", "/align", raw="x" * (MODULE.MAX_BODY_BYTES + 1))[0], 400)
        self.assertEqual(self.request(
            "POST", "/align", raw=json.dumps(self.valid_payload()), headers={"Content-Type": "text/plain"},
        )[0], 400)
        self.assertEqual(self.request("GET", "/missing?text=private"), (404, {"error": "NOT_FOUND"}))

    def test_rejects_duration_and_bad_model_timestamps(self):
        self.audio_path.write_bytes(b"too-long")
        self.assertEqual(
            self.request("POST", "/align", self.valid_payload()),
            (400, {"error": "UNSUPPORTED_AUDIO_DURATION"}),
        )
        self.audio_path.write_bytes(b"RIFF-test-audio")
        self.assertEqual(
            self.request("POST", "/align", self.valid_payload(text="时间戳")),
            (422, {"error": "INVALID_TIMESTAMPS"}),
        )


class AlignmentRuntimeTests(unittest.TestCase):
    def test_active_worker_survives_idle_deadline_and_rejects_concurrent_request(self):
        context = multiprocessing.get_context("spawn")
        entered, release = context.Event(), context.Event()
        runtime = MODULE.AlignmentRuntime(partial(fixture_model_worker, entered=entered, release=release),
                                          idle_seconds=0.01)
        self.addCleanup(runtime.expire_worker, force=True)
        with tempfile.NamedTemporaryFile() as audio, concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            first = executor.submit(runtime.align, Path(audio.name), "字", "Chinese")
            try:
                self.assertTrue(entered.wait(timeout=3))
                runtime.expire_worker()
                self.assertTrue(runtime.worker.is_alive())
                with self.assertRaises(MODULE.ServiceBusy):
                    runtime.align(Path(audio.name), "字", "Chinese")
            finally:
                release.set()
            device, status, (_, spans) = first.result(timeout=3)
            self.assertEqual((device, status, spans[0]["text"]), ("cpu", None, "字"))

    def test_token_mapping_handles_repeated_words_and_source_gaps(self):
        result = MODULE.map_tokens_to_source("Go, go！", [
            {"text": "Go", "start_time": 0.0, "end_time": 0.2},
            {"text": "go", "start_time": 0.3, "end_time": 0.5},
        ], 600)
        self.assertEqual([(span["startChar"], span["endChar"]) for span in result], [(0, 2), (4, 6)])

    def test_token_mapping_returns_exact_source_for_normalized_mixed_text(self):
        source = "😀 ＡＩ，Problem-Based Learning (PBL)"
        result = MODULE.map_tokens_to_source(source, [
            {"text": "ai", "start_time": 0.0, "end_time": 0.1},
            {"text": "ProblemBased", "start_time": 0.1, "end_time": 0.3},
            {"text": "Learning", "start_time": 0.3, "end_time": 0.5},
            {"text": "pbl", "start_time": 0.5, "end_time": 0.7},
        ], 800)
        self.assertEqual([span["text"] for span in result], ["ＡＩ", "Problem-Based", "Learning", "PBL"])
        utf16_source = source.encode("utf-16-le")
        for span in result:
            exact_source = utf16_source[span["startChar"] * 2:span["endChar"] * 2].decode("utf-16-le")
            self.assertEqual(span["text"], exact_source)

    def test_token_mapping_rejects_overlapping_timestamps(self):
        with self.assertRaisesRegex(MODULE.InvalidAlignment, "INVALID_TIMESTAMPS"):
            MODULE.map_tokens_to_source("Go, go！", [
                {"text": "Go", "start_time": 0.0, "end_time": 0.3},
                {"text": "go", "start_time": 0.2, "end_time": 0.5},
            ], 600)

    def test_device_probe_requires_matching_cuda_architecture_and_fp32_kernel(self):
        unavailable = types.SimpleNamespace(cuda=types.SimpleNamespace(is_available=lambda: False))
        self.assertEqual(MODULE.select_torch_device(unavailable), "cpu")

        cuda = Mock()
        cuda.is_available.return_value = True
        cuda.get_device_capability.return_value = (6, 1)
        cuda.get_arch_list.return_value = ["sm_70", "sm_80"]
        torch = types.SimpleNamespace(cuda=cuda)
        self.assertEqual(MODULE.select_torch_device(torch), "cpu")
        cuda.get_arch_list.return_value = ["sm_61", "sm_70"]
        tensor = Mock()
        tensor.__mul__ = Mock(return_value=tensor)
        tensor.cpu.return_value.item.return_value = 2.0
        torch.ones = Mock(return_value=tensor)
        torch.float32 = "fp32"
        self.assertEqual(MODULE.select_torch_device(torch), "cuda:0")
        torch.ones.assert_called_once_with(1, dtype="fp32", device="cuda:0")
        cuda.get_arch_list.return_value = ["sm_60", "sm_70"]
        torch.ones.reset_mock()
        self.assertEqual(MODULE.select_torch_device(torch), "cuda:0")
        torch.ones.assert_called_once_with(1, dtype="fp32", device="cuda:0")

    def test_forced_cpu_does_not_touch_a_blocked_cuda_driver(self):
        cuda = Mock()
        cuda.is_available.side_effect = AssertionError("CUDA must not be queried in CPU recovery mode")
        torch = types.SimpleNamespace(cuda=cuda)
        with patch.dict(os.environ, {"OPENPBL_ALIGNMENT_FORCE_CPU": "1"}):
            self.assertEqual(MODULE.select_torch_device(torch), "cpu")
        cuda.is_available.assert_not_called()


if __name__ == "__main__":
    unittest.main()
