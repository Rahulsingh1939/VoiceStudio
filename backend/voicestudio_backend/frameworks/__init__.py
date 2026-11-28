"""Framework registry. To add a framework, define a `Framework` and list it here."""

from .base import Framework, slugify
from .f5_tts import F5_TTS
from .rvc import RVC

REGISTRY = {f.id: f for f in (F5_TTS, RVC)}


def get_framework(framework_id: str) -> Framework:
    try:
        return REGISTRY[framework_id]
    except KeyError:
        raise ValueError(f"Unknown framework '{framework_id}'. Available: {sorted(REGISTRY)}") from None


__all__ = ["REGISTRY", "Framework", "get_framework", "slugify"]
