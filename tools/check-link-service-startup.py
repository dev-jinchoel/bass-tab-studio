"""Validate a local CI container. Does not fetch a YouTube recording."""
import json
import time
import urllib.error
import urllib.request

deadline = time.monotonic() + 30
while True:
    try:
        with urllib.request.urlopen('http://127.0.0.1:8765/health', timeout=2) as response:
            data = json.load(response)
        assert data['status'] == 'ok', data
        assert data['protocol'] == 1, data
        assert data['maxDuration'] == 480, data
        print('Container started with link-audio protocol 1 and 480-second limit.')
        break
    except (OSError, urllib.error.URLError) as error:
        if time.monotonic() >= deadline:
            raise RuntimeError('Link-audio container did not become ready') from error
        time.sleep(0.25)
