"""Shared operation lane for jobs that use the active project's media."""

from threading import Lock


class ProjectJobs:
    def __init__(self):
        self.active = Lock()

    def run(self, handler, *args):
        if not self.active.acquire(blocking=False):
            return False
        try:
            handler(*args)
        finally:
            self.active.release()
        return True
