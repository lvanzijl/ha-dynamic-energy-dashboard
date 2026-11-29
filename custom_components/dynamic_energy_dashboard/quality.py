"""Compact observed-quality intervals, independent of numerical energy accounting."""
from copy import deepcopy
import math

STATUSES = {"available", "unavailable", "invalid", "unknown", "observer_gap"}


def valid_time(at):
    if isinstance(at, bool) or not isinstance(at, (int, float)) or not math.isfinite(at):
        raise ValueError("Invalid quality timestamp")
    return at


class QualityLog:
    def __init__(self, now, saved=None):
        valid_time(now)
        self.started_at = now
        self.observed_from = now
        self.intervals = {}
        if saved is None:
            return
        if type(saved.get("schemaVersion")) is not int or saved["schemaVersion"] != 1:
            raise ValueError("Unsupported quality schema")
        checkpoint = valid_time(saved["checkpoint"])
        if checkpoint > now:
            raise ValueError("Clock moved behind persisted checkpoint")
        self.observed_from = valid_time(saved["observedFrom"])
        if self.observed_from > checkpoint:
            raise ValueError("Monitoring start follows checkpoint")
        self.intervals = deepcopy(saved["sources"])
        for rows in self.intervals.values():
            cursor = self.observed_from
            for index, row in enumerate(rows):
                start = valid_time(row["start"])
                end = row["end"]
                if row["status"] not in STATUSES or start < cursor or start > checkpoint:
                    raise ValueError("Invalid quality interval")
                if end is None:
                    if index != len(rows) - 1:
                        raise ValueError("Open non-final quality interval")
                    row["end"] = checkpoint
                else:
                    if valid_time(end) < start or end > checkpoint:
                        raise ValueError("Invalid quality interval")
                cursor = row["end"]
            self._append(rows, checkpoint, "observer_gap")

    @staticmethod
    def _append(rows, at, status):
        if rows:
            previous = rows[-1]
            if at < previous["start"]:
                raise ValueError("Quality time moved backwards")
            if previous["end"] is not None and at < previous["end"]:
                raise ValueError("Overlapping quality interval")
            if previous["end"] is None and previous["status"] == status:
                return
            if previous["end"] is None:
                previous["end"] = at
            if at == previous["start"]:
                rows.pop()
        rows.append({"start": at, "end": None, "status": status})

    def observe(self, source_id, at, status):
        valid_time(at)
        if not isinstance(source_id, str) or not source_id or status not in STATUSES:
            raise ValueError("Invalid quality observation")
        if at < self.started_at:
            raise ValueError("Observation before monitoring start")
        rows = self.intervals.setdefault(source_id, [])
        self._append(rows, at, status)

    def export(self, now):
        valid_time(now)
        if now < self.observed_from or any(rows and rows[-1]["start"] > now for rows in self.intervals.values()):
            raise ValueError("Checkpoint before observations")
        return {"schemaVersion": 1, "observedFrom": self.observed_from,
                "checkpoint": now, "sources": deepcopy(self.intervals)}

    def snapshot(self, start, end, now):
        valid_time(start), valid_time(end), valid_time(now)
        if end <= start or end > now:
            raise ValueError("Invalid quality range")
        return {source: {"intervals": [
            {**row, "start": max(row["start"], start),
             "end": min(row["end"] if row["end"] is not None else now, end)}
            for row in rows if row["start"] < end and (row["end"] is None or row["end"] > start)
        ]} for source, rows in self.intervals.items()}

