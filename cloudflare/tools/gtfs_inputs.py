"""入力順は時刻表のグループ番号に影響する。"""
import sys
from zipfile import ZipFile

FEEDS = ("kumabus", "toshibus", "sankobus", "dentetsu")


def require_dates(archive):
    if "calendar_dates.txt" not in archive.namelist():
        raise ValueError(f"{archive.filename}: calendar_dates.txt がありません")


def check_feeds(directory):
    for path in sorted(directory.glob("*.zip")):
        if path.stem not in FEEDS and path.stem != "shiden":
            print(f"警告: 未登録の事業者の可能性があります。対象外: {path}", file=sys.stderr)
    for slug in FEEDS:
        with ZipFile(directory / (slug + ".zip")) as archive:
            require_dates(archive)
