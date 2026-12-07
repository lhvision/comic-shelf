from __future__ import annotations

import logging

from .base import ComicProvider
from .copymanga import CopyMangaProvider
from .jm import JMProvider
from .local import LocalProvider
from .picacg import PicacgProvider

logger = logging.getLogger(__name__)

PROVIDERS: dict[str, ComicProvider] = {
    "jm": JMProvider(),
    "local": LocalProvider(),
    "picacg": PicacgProvider(),
    "copymanga": CopyMangaProvider(),
}


def get_provider(key: str) -> ComicProvider:
    try:
        return PROVIDERS[key]
    except KeyError as exc:
        from fastapi import HTTPException

        raise HTTPException(
            status_code=404,
            detail=f"Unknown source '{key}'. Available sources: {', '.join(PROVIDERS)}",
        ) from exc


def provider_list() -> list[dict]:
    return [
        {
            **provider.describe(),
            "description": provider.__doc__ or "",
        }
        for provider in PROVIDERS.values()
    ]


def shutdown_providers() -> None:
    """Release background resources (e.g., fetch thread pools) held by all registered providers."""
    for key, provider in PROVIDERS.items():
        try:
            provider.shutdown()
        except Exception as exc:
            logger.warning("Failed to shut down provider '%s': %s", key, exc)
