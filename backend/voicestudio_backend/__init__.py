"""VoiceStudio backend.

Runs locally next to the Tauri shell. It exposes a token-protected HTTP API on
127.0.0.1 and drives training / inference jobs on Google Colab GPUs through the
official ``colab`` CLI (``pip install google-colab-cli``).
"""

__version__ = "0.1.0"
