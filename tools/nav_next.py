"""How long the publish job should wait before starting itself again, so the website gets each
day's fund NAVs the same evening even though GitHub starts scheduled runs hours late or skips them.

Prints a number of seconds to wait, or 0 for "no need to run again".
  * Weekdays: AMFI posts NAVs fund by fund between about 7 pm and midnight IST. Until (almost) every
    fund has the day's NAV, check again every 15 minutes (before 6:40 pm: wait until 6:40 pm).
  * Early morning (Tue-Sat, before 10 am): keep checking every 30 minutes for the previous day's late NAVs.
  * Weekends, or once the day's NAVs are in: 0.
"""
import datetime as dt
import re
import sys
from collections import Counter

import requests

AMFI = "https://www.amfiindia.com/spages/NAVAll.txt"
MAX_SLEEP = 5 * 3600  # a GitHub job may run 6 h


def counts():
    t = requests.get(AMFI, timeout=120, headers={"User-Agent": "Mozilla/5.0"}).text
    c = Counter()
    for m in re.finditer(r";(\d{2}-\w{3}-\d{4})\s*$", t, re.M):
        c[dt.datetime.strptime(m.group(1), "%d-%b-%Y").date()] += 1
    return c


def prev_weekday(d):
    d -= dt.timedelta(days=1)
    while d.weekday() >= 5:
        d -= dt.timedelta(days=1)
    return d


def done(c, day):
    """The day's NAVs are in when it has at least 95% as many funds as the busiest recent day."""
    ref = max((n for d, n in c.items() if day - dt.timedelta(days=7) <= d < day), default=0)
    return c.get(day, 0) >= max(1000, 0.95 * ref)


def wait_seconds(now, c):
    """now = IST datetime (naive)."""
    wd, mins = now.weekday(), now.hour * 60 + now.minute
    if wd <= 4 and mins >= 12 * 60:  # weekday afternoon / evening: today's NAVs
        if done(c, now.date()):
            return 0
        start = now.replace(hour=18, minute=40, second=0, microsecond=0)
        return min(MAX_SLEEP, int((start - now).total_seconds())) if now < start else 15 * 60
    if 1 <= wd <= 5 and mins < 10 * 60:  # next morning: the previous weekday's late NAVs
        return 0 if done(c, prev_weekday(now.date())) else 30 * 60
    return 0


if __name__ == "__main__":
    now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None) + dt.timedelta(hours=5, minutes=30)
    try:
        s = wait_seconds(now, counts())
    except Exception as e:  # AMFI unreachable: try again later in the evening window
        print(f"AMFI check failed: {e}", file=sys.stderr)
        s = 15 * 60 if now.weekday() <= 4 and now.hour >= 18 else 0
    print(s)
