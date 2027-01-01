"""Environment-driven settings. Secrets live only on the server (never in logs)."""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "好记账"
    version: str = "1.0.10"

    db_path: str = "./data/bill.sqlite"

    # Comma separated list of extra origins allowed to make credentialed requests.
    allowed_origins: str = "capacitor://localhost,http://tauri.localhost"
    cookie_secure: bool = False

    access_ttl: int = 15 * 60
    refresh_ttl: int = 30 * 24 * 3600
    invite_ttl: int = 72 * 3600

    # AI (OpenAI compatible). All three must be set to enable AI.
    ai_base_url: str = ""
    ai_api_key: str = ""
    ai_model: str = ""
    ai_timeout: float = 60.0
    ai_daily_limit: int = 30
    ai_max_output_tokens: int = 800
    ai_temperature: float = 0.4

    # OCR: leave empty to auto-detect whether `rapidocr` is installed.
    ocr_enabled: str = ""
    ocr_per_hour: int = 60

    # 回收站保留时长（小时），超过后自动彻底删除；0 表示不自动删除
    trash_retention_hours: int = 72

    max_upload_bytes: int = 100 * 1024
    max_avatar_bytes: int = 100 * 1024

    # Directory with the built web app. Empty -> <server>/static if it exists.
    static_dir: str = ""

    @property
    def origin_list(self) -> list[str]:
        return [o.strip() for o in self.allowed_origins.split(",") if o.strip()]

    @property
    def ai_enabled(self) -> bool:
        return bool(self.ai_base_url.strip() and self.ai_api_key.strip() and self.ai_model.strip())

    @property
    def resolved_static_dir(self) -> Path | None:
        raw = self.static_dir.strip() or os.environ.get("STATIC_DIR", "").strip()
        candidate = Path(raw) if raw else Path(__file__).resolve().parent.parent / "static"
        try:
            if candidate.is_dir() and (candidate / "index.html").is_file():
                return candidate
        except OSError:
            return None
        return None


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()


def reset_settings_cache() -> None:
    get_settings.cache_clear()
