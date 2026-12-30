"""Watch the library folder and trigger a (debounced) incremental scan on any change."""
from __future__ import annotations

import threading

from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

from .config import SUPPORTED_EXTS, settings
from .indexer import indexer


class _Handler(FileSystemEventHandler):
    def __init__(self, delay: float = 1.5) -> None:
        self.delay = delay
        self._timer: threading.Timer | None = None
        self._lock = threading.Lock()

    def on_any_event(self, event: FileSystemEvent) -> None:
        paths = [getattr(event, "src_path", ""), getattr(event, "dest_path", "")]
        if event.is_directory or not any(str(p).lower().endswith(tuple(SUPPORTED_EXTS)) for p in paths):
            return
        with self._lock:  # debounce bursts (editor saves, copying many files)
            if self._timer:
                self._timer.cancel()
            self._timer = threading.Timer(self.delay, indexer.scan)
            self._timer.daemon = True
            self._timer.start()


_observer: Observer | None = None


def start() -> None:
    global _observer
    if _observer:
        return
    _observer = Observer()
    _observer.schedule(_Handler(), str(settings.library_dir), recursive=True)
    _observer.daemon = True
    _observer.start()


def stop() -> None:
    if _observer:
        _observer.stop()
