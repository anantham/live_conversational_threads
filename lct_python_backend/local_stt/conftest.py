"""Keep every test in this directory away from the live per-caller usage log.

server.py writes ~/Library/Logs/m5-usage/mlx-stt.jsonl (usage_log.py), the file the
M5's daily usage summary reads. Tests must never add lines to it, so the directory
is pointed at a private temporary one before any test module imports server.
"""
import os
import tempfile

os.environ["M5_USAGE_LOG_DIR"] = tempfile.mkdtemp(prefix="m5-usage-test-")
