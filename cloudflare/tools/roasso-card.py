#!/usr/bin/env python3
"""Generate a Roasso home-game card and a social post draft."""
import argparse
from datetime import date, datetime
import json
import os
from pathlib import Path
import re

from PIL import Image, ImageDraw, ImageFont

PUBLIC = Path(__file__).resolve().parent.parent / "public"
WIDTH, HEIGHT = 1080, 1350


def match_date(event):
    value = event.get("to")
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            return None
    return None


def select_event(events, event_id):
    if event_id is not None:
        for event in events:
            if event.get("id") == event_id:
                return event
        raise ValueError(f"event-id が見つかりません: {event_id}")

    candidates = [
        event for event in events
        if event.get("style") == "matchday" and (event.get("id") or "").startswith("roasso-")
    ]
    if not candidates:
        raise ValueError("ロアッソ熊本の matchday イベントが見つかりません")
    dated = [(day, event) for event in candidates if (day := match_date(event))]
    today = date.today()
    upcoming = [entry for entry in dated if entry[0] >= today]
    if upcoming:
        return min(upcoming, key=lambda entry: entry[0])[1]
    if dated:
        return max(dated, key=lambda entry: entry[0])[1]
    return candidates[0]


def match_details(event):
    heading = event.get("heading") or event.get("title") or ""
    opponent = heading.partition("ロアッソ熊本 vs ")[2].strip()
    kickoff_at = event.get("kickoffAt")
    dt = None
    if isinstance(kickoff_at, str):
        try:
            dt = datetime.fromisoformat(kickoff_at)
        except ValueError:
            pass
    lines = [line.get("text") or "" for line in event.get("lines") or []]
    if dt is not None:
        day = dt.date()
        kickoff = f"{dt.hour}:{dt.minute:02d}"
    else:
        day = match_date(event)
        kickoff = next(
            (match[1] for line in lines if (match := re.search(r"(\d{1,2}:\d{2})キックオフ", line))),
            None,
        )
    venue = ((event.get("destination") or {}).get("name") or "").strip()
    missing = [
        name for name, value in (
            ("対戦相手 (heading/title)", opponent),
            ("日付 (to)", day),
            ("キックオフ (lines)", kickoff),
            ("会場 (destination.name)", venue),
        ) if not value
    ]
    if missing:
        raise ValueError("不足項目: " + "、".join(missing))

    shuttle = any("シャトル" in text for text in lines + (event.get("notes") or []))
    return opponent, day, kickoff, venue, shuttle


def font_path(weight):
    env_name = f"ROASSO_CARD_FONT_{weight.upper()}"
    override = os.environ.get(env_name)
    if override and Path(override).is_file():
        return Path(override)
    fonts = Path("/usr/share/fonts")
    default = fonts / "opentype" / "noto" / f"NotoSansCJK-{weight}.ttc"
    if default.is_file():
        return default
    for path in sorted(fonts.glob("**/NotoSansCJK*.ttc")):
        if weight in path.name and path.is_file():
            return path
    raise ValueError(f"Noto Sans CJK {weight} が見つかりません ({env_name})")


def background():
    img = Image.new("RGB", (WIDTH, HEIGHT))
    draw = ImageDraw.Draw(img)
    dark, red, light = (165, 0, 23), (214, 0, 28), (232, 56, 79)
    for y in range(HEIGHT):
        for x in range(0, WIDTH, 4):
            fraction = x / WIDTH * 0.55 + y / HEIGHT * 0.45
            if fraction < 0.55:
                start, end, mix = dark, red, fraction / 0.55
            else:
                start, end, mix = red, light, (fraction - 0.55) / 0.45
            color = tuple(int(a + (b - a) * mix) for a, b in zip(start, end))
            draw.line((x, y, x + 3, y), fill=color)

    overlay = Image.new("RGBA", img.size)
    draw = ImageDraw.Draw(overlay)
    draw.ellipse((750, -160, 1270, 360), fill=(255, 255, 255, 26))
    draw.ellipse((520, 60, 840, 380), fill=(255, 255, 255, 16))
    draw.ellipse((-140, 790, 300, 1230), fill=(0, 0, 0, 30))
    return Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB")


def build_card(opponent, date_label, kickoff, venue, shuttle):
    bold, regular = font_path("Bold"), font_path("Regular")
    img = background()
    draw = ImageDraw.Draw(img, "RGBA")

    def font(size, path=bold):
        return ImageFont.truetype(str(path), size)

    def fit(text, size, max_width):
        face = font(size)
        width = draw.textlength(text, font=face)
        if width > max_width:
            face = font(max(1, int(size * max_width / width)))
        return face

    def center(text, y, face, fill="white"):
        x = (WIDTH - draw.textlength(text, font=face)) / 2
        draw.text((x, y), text, font=face, fill=fill)

    badge = "ホームゲーム開催！"
    badge_font = font(44)
    badge_width = draw.textlength(badge, font=badge_font) + 72
    left = (WIDTH - badge_width) / 2
    draw.rounded_rectangle((left, 84, left + badge_width, 168), radius=42, fill="black")
    center(badge, 100, badge_font)
    center("ロアッソ熊本", 236, font(148))

    vs_font = font(64)
    vs_width = draw.textlength("vs", font=vs_font)
    gap = 36
    opponent_font = fit(opponent, 84, 900 - vs_width - gap)
    total = vs_width + gap + draw.textlength(opponent, font=opponent_font)
    x = (WIDTH - total) / 2
    draw.text((x, 444), "vs", font=vs_font, fill=(255, 255, 255, 200))
    draw.text((x + vs_width + gap, 430), opponent, font=opponent_font, fill="white")
    draw.line((140, 600, WIDTH - 140, 600), fill=(255, 255, 255, 120), width=3)

    center(date_label + kickoff, 648, font(96))
    center("キックオフ", 772, font(56), fill=(255, 255, 255, 225))
    center(venue, 872, fit(venue, 62, 900))
    if shuttle:
        draw.rounded_rectangle((90, 1010, WIDTH - 90, 1114), radius=52, fill="white")
        center("シャトルバスも出るよ！", 1032, font(52), fill=(165, 0, 23))

    band_y = 1186
    draw.rectangle((0, band_y, WIDTH, HEIGHT), fill=(38, 37, 31))
    with Image.open(PUBLIC / "icon-512-v4.png") as source:
        icon = source.convert("RGB").resize((104, 104))
    mask = Image.new("L", icon.size)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, 103, 103), radius=24, fill=255)
    img.paste(icon, (64, band_y + 30), mask)
    draw.text((196, band_y + 34), "バスどこで探してね", font=font(54), fill=(243, 239, 228))
    draw.text((198, band_y + 106), "norukuma.com", font=font(34, regular), fill=(243, 239, 228, 190))
    return img


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--events", type=Path, default=PUBLIC / "events.json")
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--event-id")
    args = parser.parse_args()
    try:
        data = json.loads(args.events.read_text(encoding="utf-8"))
        event = select_event(data["events"], args.event_id)
        opponent, day, kickoff, venue, shuttle = match_details(event)
        weekday = "月火水木金土日"[day.weekday()]
        label = f"{day.month}月{day.day}日（{weekday}）"
        img = build_card(opponent, label, kickoff, venue, shuttle)
        post = f"{label}はロアッソ熊本のホームゲーム！{opponent}戦、{kickoff}キックオフ。"
        if shuttle:
            post += f"{venue}へはシャトルバスも出るよ。"
        post += "バスはバスどこで探してね。#熊本\n"

        args.out_dir.mkdir(parents=True, exist_ok=True)
        stamp = day.strftime("%Y%m%d")
        img.save(args.out_dir / f"roasso-card-{stamp}.png")
        (args.out_dir / f"roasso-post-{stamp}.txt").write_text(post, encoding="utf-8", newline="\n")
    except (KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(1, f"roasso-card: {error}\n")


if __name__ == "__main__":
    main()
