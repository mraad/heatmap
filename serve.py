"""Serve app/ on http://localhost:8765 with HTTP Range support.

ArcGIS ParquetLayer reads GeoParquet with Range requests; `python3 -m http.server` ignores them.
Usage: python3 serve.py [port]
"""

import os
import re
import sys
from functools import partial
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def byte_range(header: str, size: int) -> tuple[int, int] | None:
    """Single 'bytes=a-b' Range header -> inclusive (start, end); None = ignore header. start > end = unsatisfiable."""
    m = re.fullmatch(r"bytes=(\d*)-(\d*)", header)
    if not m or m.groups() == ("", ""):
        return None
    a, b = m.groups()
    if not a:  # suffix range: last b bytes, whole file if b > size
        return max(size - int(b), 0), size - 1
    return int(a), min(int(b) if b else size - 1, size - 1)


assert byte_range("bytes=0-3", 10) == (0, 3)
assert byte_range("bytes=5-", 10) == (5, 9)
assert byte_range("bytes=-8", 10) == (2, 9)
assert byte_range("bytes=-20", 10) == (0, 9)
assert byte_range("bytes=12-15", 10) == (12, 9)  # past the end: unsatisfiable
assert byte_range("bytes=-", 10) is None
assert byte_range("bytes=0-1,4-5", 10) is None  # multiple ranges: send the whole file
assert byte_range("", 10) is None


class RangeHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")  # a rebuild must never pair new cells with an old meta.json
        super().end_headers()

    def send_head(self):
        path = self.translate_path(self.path)
        if not os.path.isfile(path) or (rng := byte_range(self.headers.get("Range", ""), os.path.getsize(path))) is None:
            return super().send_head()
        size = os.path.getsize(path)
        start, end = rng
        if start > end:
            self.send_error(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
            return None
        f = open(path, "rb")
        f.seek(start)
        self.send_response(HTTPStatus.PARTIAL_CONTENT)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        self.remaining = end - start + 1
        return f

    def copyfile(self, source, outputfile):
        n = getattr(self, "remaining", None)
        if n is None:
            return super().copyfile(source, outputfile)
        while n > 0 and (chunk := source.read(min(n, 1 << 16))):
            outputfile.write(chunk)
            n -= len(chunk)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    handler = partial(RangeHandler, directory=str(Path(__file__).parent / "app"))
    print(f"Serving app/ on http://localhost:{port}/")
    ThreadingHTTPServer(("localhost", port), handler).serve_forever()
