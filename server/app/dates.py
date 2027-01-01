"""Calendar helpers. Mirrors apps/web/src/core/date.ts so the server and the
client always agree on period windows (doc §8: same-days comparison rule)."""

from __future__ import annotations

import calendar
import re
from datetime import date, timedelta
from typing import Any

DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def pad2(n: int) -> str:
    return f"{n:02d}" if n < 10 else str(n)


def is_valid_day(value: Any) -> bool:
    if not isinstance(value, str) or not DAY_RE.match(value):
        return False
    try:
        y, m, d = (int(p) for p in value.split("-"))
        date(y, m, d)
        return True
    except ValueError:
        return False


def parse_day(value: str) -> date:
    y, m, d = (int(p) for p in value.split("-"))
    return date(y, m, d)


def fmt_day(dt: date) -> str:
    return f"{dt.year:04d}-{pad2(dt.month)}-{pad2(dt.day)}"


def day_to_utc_ms(day: str) -> int:
    dt = parse_day(day)
    return calendar.timegm((dt.year, dt.month, dt.day, 0, 0, 0)) * 1000


def add_days(day: str, n: int) -> str:
    return fmt_day(parse_day(day) + timedelta(days=n))


def diff_days(start: str, end: str) -> int:
    return (parse_day(end) - parse_day(start)).days


def days_in_month(year: int, month: int) -> int:
    return calendar.monthrange(year, month)[1]


def start_of_month(day: str) -> str:
    return f"{day[:7]}-01"


def end_of_month(day: str) -> str:
    y, m = int(day[:4]), int(day[5:7])
    return f"{y:04d}-{pad2(m)}-{pad2(days_in_month(y, m))}"


def weekday_index(day: str) -> int:
    """Monday = 0 … Sunday = 6."""
    return parse_day(day).weekday()


def start_of_week(day: str) -> str:
    return add_days(day, -weekday_index(day))


def start_of_year(day: str) -> str:
    return f"{day[:4]}-01-01"


def end_of_year(day: str) -> str:
    return f"{day[:4]}-12-31"


def add_months(day: str, n: int) -> str:
    y, m, d = int(day[:4]), int(day[5:7]), int(day[8:10])
    idx = y * 12 + (m - 1) + n
    ny, nm = divmod(idx, 12)
    nm += 1
    return f"{ny:04d}-{pad2(nm)}-{pad2(min(d, days_in_month(ny, nm)))}"


def add_years(day: str, n: int) -> str:
    return add_months(day, n * 12)


def format_month_day(day: str, with_year: bool = False) -> str:
    y, m, d = int(day[:4]), int(day[5:7]), int(day[8:10])
    return f"{y}年{m}月{d}日" if with_year else f"{m}月{d}日"


def format_month_title(day: str) -> str:
    return f"{int(day[:4])}年{int(day[5:7])}月"


def _prev_period_bounds(preset: str, full_start: str) -> tuple[str, str]:
    if preset == "week":
        return add_days(full_start, -7), add_days(full_start, -1)
    if preset == "month":
        start = add_months(full_start, -1)
        return start, end_of_month(start)
    start = add_years(full_start, -1)
    return start, end_of_year(start)


def _short_range(start: str, end: str, ref_year: str | None = None) -> str:
    sy, ey = start[:4], end[:4]
    use_year = (sy != ref_year or ey != ref_year) if ref_year else (sy != ey)
    if start == end:
        return format_month_day(start, use_year)
    if use_year:
        return f"{format_month_day(start, True)}–{format_month_day(end, True)}"
    if start[:7] == end[:7]:
        return f"{format_month_day(start)}–{int(end[8:10])}日"
    return f"{format_month_day(start)}–{format_month_day(end)}"


def period_window(
    preset: str,
    anchor: str,
    today: str,
    custom: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Port of periodWindow() from core/date.ts. Days are YYYY-MM-DD strings."""
    safe_today = today if is_valid_day(today) else fmt_day(date.today())
    safe_anchor = anchor if is_valid_day(anchor) else safe_today

    if preset == "all":
        return {
            "preset": "all",
            "anchor": safe_anchor,
            "curStart": "0000-01-01",
            "curEnd": "9999-12-31",
            "fullStart": "0000-01-01",
            "fullEnd": "9999-12-31",
            "prevStart": None,
            "prevEnd": None,
            "isOngoing": True,
            "isFuture": False,
            "elapsedDays": 0,
            "totalDays": 0,
            "label": "全部",
            "prevLabel": None,
            "scopeText": "全部时间",
        }

    if preset == "custom":
        start = custom.get("start") if custom and is_valid_day(custom.get("start")) else safe_anchor
        end = custom.get("end") if custom and is_valid_day(custom.get("end")) else start
        assert start is not None and end is not None
        if start > end:
            start, end = end, start
        length = diff_days(start, end) + 1
        prev_start = add_days(start, -length)
        prev_end = add_days(start, -1)
        is_future = start > safe_today
        is_ongoing = start <= safe_today <= end
        cur_end = min(end, safe_today)
        elapsed = diff_days(start, cur_end) + 1 if cur_end >= start else 0
        label = _short_range(start, end)
        prev_label = _short_range(prev_start, prev_end, start[:4])
        return {
            "preset": "custom",
            "anchor": safe_anchor,
            "curStart": start,
            "curEnd": cur_end,
            "fullStart": start,
            "fullEnd": end,
            "prevStart": prev_start,
            "prevEnd": prev_end,
            "isOngoing": is_ongoing,
            "isFuture": is_future,
            "elapsedDays": elapsed,
            "totalDays": length,
            "label": label,
            "prevLabel": prev_label,
            "scopeText": label,
        }

    if preset == "week":
        full_start = start_of_week(safe_anchor)
        full_end = add_days(full_start, 6)
    elif preset == "year":
        full_start = start_of_year(safe_anchor)
        full_end = end_of_year(safe_anchor)
    else:
        preset = "month"
        full_start = start_of_month(safe_anchor)
        full_end = end_of_month(safe_anchor)

    total_days = diff_days(full_start, full_end) + 1
    prev_start, prev_end = _prev_period_bounds(preset, full_start)
    is_future = full_start > safe_today
    is_ongoing = full_start <= safe_today <= full_end
    cur_end = add_days(full_start, -1) if is_future else min(full_end, safe_today)
    elapsed = 0 if is_future else diff_days(full_start, cur_end) + 1

    if is_ongoing:
        prev_end = min(add_days(prev_start, elapsed - 1), prev_end)

    if preset == "week":
        label = f"{format_month_day(full_start, True)} – {format_month_day(full_end, True)}"
        prev_label = _short_range(prev_start, prev_end)
    elif preset == "month":
        label = format_month_title(full_start)
        ref_year = full_start[:4]
        prev_label = _short_range(prev_start, prev_end, ref_year)
    else:
        label = f"{full_start[:4]}年"
        full_prev_start, full_prev_end = _prev_period_bounds("year", full_start)
        if prev_start[:4] == prev_end[:4] and prev_start == full_prev_start and prev_end == full_prev_end:
            prev_label = f"{prev_start[:4]}年"
        else:
            prev_label = _short_range(prev_start, prev_end, full_start[:4])

    return {
        "preset": preset,
        "anchor": safe_anchor,
        "curStart": full_start,
        "curEnd": cur_end,
        "fullStart": full_start,
        "fullEnd": full_end,
        "prevStart": prev_start,
        "prevEnd": prev_end,
        "isOngoing": is_ongoing,
        "isFuture": is_future,
        "elapsedDays": elapsed,
        "totalDays": total_days,
        "label": label,
        "prevLabel": prev_label,
        "scopeText": label,
    }
