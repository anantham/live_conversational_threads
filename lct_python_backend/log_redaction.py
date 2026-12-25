"""Keep URL query tokens out of log output.

`GET /api/conversations/{id}/audio?token=<AUDIO_DOWNLOAD_TOKEN>` carries the audio download
secret in its query string (an <audio> tag cannot send a bearer header). uvicorn's access log
records the full path, so without this filter every playback would write the secret into
`logs/backend.log`. The filter rewrites the value of any `token=` query parameter in a record's
message and string arguments before any handler formats it.
"""

from __future__ import annotations

import logging
import re

# The parameter name may arrive percent-encoded (`%74oken=` decodes to `token=` for FastAPI while
# the access log keeps the raw query), so each letter may be written either way.
_NAME = "".join(f"(?:{c}|%{ord(c):02x}|%{ord(c.upper()):02x})" for c in "token")
_QUERY_TOKEN = re.compile(rf"(?i)([?&]{_NAME}=)[^&\s\"#]+")
REDACTED = "[REDACTED]"


def redact_query_tokens(text: str) -> str:
    return _QUERY_TOKEN.sub(lambda m: m.group(1) + REDACTED, text)


class QueryTokenRedactionFilter(logging.Filter):
    """Redacts `token=` query values in place; never drops a record.

    Arguments are rewritten element by element rather than pre-formatted, because uvicorn's
    access formatter unpacks `record.args` as a fixed-length tuple.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = redact_query_tokens(record.msg)
        if isinstance(record.args, tuple):
            record.args = tuple(redact_query_tokens(a) if isinstance(a, str) else a for a in record.args)
        elif isinstance(record.args, dict):
            record.args = {k: redact_query_tokens(v) if isinstance(v, str) else v for k, v in record.args.items()}
        return True


def install_query_token_redaction(*handlers: logging.Handler) -> QueryTokenRedactionFilter:
    """Attach the filter to the given handlers and to the `uvicorn.access` logger itself.

    A logger-level filter on `uvicorn.access` also covers uvicorn's own stderr handler, which
    this process does not create; handler-level filters cover records that propagate from
    `lct_python_backend.*` child loggers (logger filters do not apply to propagated records).
    """
    redaction = QueryTokenRedactionFilter()
    access = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, QueryTokenRedactionFilter) for f in access.filters):
        access.addFilter(redaction)
    for handler in handlers:
        if not any(isinstance(f, QueryTokenRedactionFilter) for f in handler.filters):
            handler.addFilter(redaction)
    return redaction
