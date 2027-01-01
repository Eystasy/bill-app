"""Period window parity with apps/web/src/core/date.ts (doc §8)."""

from __future__ import annotations

from app.dates import add_days, add_months, is_valid_day, period_window


def test_month_ongoing_compares_same_elapsed_days():
    w = period_window("month", "2026-12-10", "2026-12-20")
    assert (w["fullStart"], w["fullEnd"]) == ("2026-12-01", "2026-12-31")
    assert (w["curStart"], w["curEnd"]) == ("2026-12-01", "2026-12-20")
    assert (w["prevStart"], w["prevEnd"]) == ("2026-11-01", "2026-11-20")
    assert w["isOngoing"] is True and w["isFuture"] is False
    assert (w["elapsedDays"], w["totalDays"]) == (20, 31)
    assert w["label"] == "2026年12月"
    assert w["prevLabel"] == "11月1日–20日"


def test_month_closed_period_compares_full_previous_month():
    w = period_window("month", "2026-10-15", "2026-12-20")
    assert w["isOngoing"] is False
    assert (w["curStart"], w["curEnd"]) == ("2026-10-01", "2026-10-31")
    assert (w["prevStart"], w["prevEnd"]) == ("2026-09-01", "2026-09-30")
    assert w["prevLabel"] == "9月1日–30日"
    assert w["elapsedDays"] == 31


def test_month_future_has_no_elapsed_days():
    w = period_window("month", "2027-02-10", "2026-12-20")
    assert w["isFuture"] is True and w["isOngoing"] is False
    assert w["elapsedDays"] == 0
    assert (w["prevStart"], w["prevEnd"]) == ("2027-01-01", "2027-01-31")
    assert (w["fullEnd"], w["totalDays"]) == ("2027-02-28", 28)


def test_cross_year_january_compares_december():
    w = period_window("month", "2027-01-03", "2027-01-10")
    assert (w["prevStart"], w["prevEnd"]) == ("2026-12-01", "2026-12-10")
    assert w["prevLabel"] == "2026年12月1日–2026年12月10日"
    assert w["label"] == "2027年1月"


def test_cross_year_december_compares_november_same_year():
    w = period_window("month", "2026-12-20", "2026-12-20")
    assert (w["prevStart"], w["prevEnd"]) == ("2026-11-01", "2026-11-20")
    assert w["prevLabel"] == "11月1日–20日"


def test_february_end_and_march_clamping():
    feb = period_window("month", "2026-02-28", "2026-02-28")
    assert (feb["fullStart"], feb["fullEnd"]) == ("2026-02-01", "2026-02-28")
    assert feb["totalDays"] == 28
    assert (feb["prevStart"], feb["prevEnd"]) == ("2026-01-01", "2026-01-28")
    assert feb["elapsedDays"] == 28

    # 31 elapsed days in March, but February only has 28 → clamp to Feb 28.
    mar = period_window("month", "2026-03-31", "2026-03-31")
    assert (mar["fullStart"], mar["fullEnd"]) == ("2026-03-01", "2026-03-31")
    assert (mar["prevStart"], mar["prevEnd"]) == ("2026-02-01", "2026-02-28")
    assert mar["elapsedDays"] == 31
    assert mar["prevLabel"] == "2月1日–28日"

    # Leap year February.
    leap = period_window("month", "2028-02-29", "2028-02-29")
    assert leap["fullEnd"] == "2028-02-29" and leap["totalDays"] == 29


def test_months_before_february_closed():
    w = period_window("month", "2026-03-10", "2026-12-20")
    assert w["isOngoing"] is False
    assert (w["prevStart"], w["prevEnd"]) == ("2026-02-01", "2026-02-28")
    assert w["prevLabel"] == "2月1日–28日"


def test_year_ongoing_and_cross_year():
    w = period_window("year", "2026-06-01", "2026-12-20")
    assert (w["fullStart"], w["fullEnd"]) == ("2026-01-01", "2026-12-31")
    assert (w["curStart"], w["curEnd"]) == ("2026-01-01", "2026-12-20")
    assert (w["prevStart"], w["prevEnd"]) == ("2025-01-01", "2025-12-20")
    assert w["elapsedDays"] == 354 and w["totalDays"] == 365
    assert w["label"] == "2026年"
    assert w["prevLabel"] == "2025年1月1日–2025年12月20日"

    # A closed year compares against the full previous year.
    closed = period_window("year", "2025-06-01", "2026-12-20")
    assert closed["isOngoing"] is False
    assert (closed["prevStart"], closed["prevEnd"]) == ("2024-01-01", "2024-12-31")
    assert closed["prevLabel"] == "2024年"

    # On Dec 31 of an ongoing year the previous year is fully compared.
    last_day = period_window("year", "2026-12-31", "2026-12-31")
    assert (last_day["prevStart"], last_day["prevEnd"]) == ("2025-01-01", "2025-12-31")
    assert last_day["prevLabel"] == "2025年"


def test_week_ongoing_and_closed():
    # 2026-12-20 is a Sunday; the week starts on Monday 2026-12-14.
    w = period_window("week", "2026-12-20", "2026-12-20")
    assert (w["fullStart"], w["fullEnd"]) == ("2026-12-14", "2026-12-20")
    assert w["elapsedDays"] == 7
    assert (w["prevStart"], w["prevEnd"]) == ("2026-12-07", "2026-12-13")

    mid = period_window("week", "2026-12-16", "2026-12-16")
    assert (mid["curStart"], mid["curEnd"]) == ("2026-12-14", "2026-12-16")
    assert (mid["prevStart"], mid["prevEnd"]) == ("2026-12-07", "2026-12-09")
    assert mid["elapsedDays"] == 3

    closed = period_window("week", "2026-12-01", "2026-12-20")
    assert closed["isOngoing"] is False
    assert (closed["fullStart"], closed["fullEnd"]) == ("2026-11-30", "2026-12-06")
    assert (closed["prevStart"], closed["prevEnd"]) == ("2026-11-23", "2026-11-29")
    assert closed["prevLabel"] == "11月23日–29日"


def test_custom_range_adjacent_equal_length():
    w = period_window("custom", "2026-12-01", "2026-12-20", {"start": "2026-12-01", "end": "2026-12-10"})
    assert (w["curStart"], w["curEnd"]) == ("2026-12-01", "2026-12-10")
    assert (w["prevStart"], w["prevEnd"]) == ("2026-11-21", "2026-11-30")
    assert w["isOngoing"] is False
    assert w["elapsedDays"] == 10 and w["totalDays"] == 10

    # Ongoing custom range ends today.
    on = period_window("custom", "2026-12-10", "2026-12-20", {"start": "2026-12-21", "end": "2026-12-01"})
    assert (on["curStart"], on["curEnd"]) == ("2026-12-01", "2026-12-20")
    assert on["isOngoing"] is True and on["elapsedDays"] == 20


def test_all_has_no_comparison():
    w = period_window("all", "2026-12-20", "2026-12-20")
    assert w["prevStart"] is None and w["prevEnd"] is None
    assert w["label"] == "全部" and w["totalDays"] == 0


def test_day_helpers_and_validation():
    assert is_valid_day("2026-12-31") is True
    assert is_valid_day("2026-02-30") is False
    assert is_valid_day("2026-2-3") is False
    assert is_valid_day(None) is False
    assert add_days("2026-12-31", 1) == "2027-01-01"
    assert add_months("2026-01-31", 1) == "2026-02-28"
    assert add_months("2024-02-29", 12) == "2025-02-28"
    assert add_months("2026-01-15", -13) == "2024-12-15"
