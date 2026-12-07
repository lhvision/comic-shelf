from __future__ import annotations

from .base import ComicProvider
from .copymanga import CopyMangaProvider
from .jm import JMProvider
from .local import LocalProvider
from .picacg import PicacgProvider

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
    for provider in PROVIDERS.values():
        provider.shutdown()
