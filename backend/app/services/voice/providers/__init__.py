"""Voice provider adapters package."""

from app.services.voice.providers.azure import AzureSpeechProvider
from app.services.voice.providers.cartesia import CartesiaVoiceProvider
from app.services.voice.providers.edge import EdgeTTSProvider
from app.services.voice.providers.elevenlabs import ElevenLabsProvider
from app.services.voice.providers.fish_audio import FishAudioProvider
from app.services.voice.providers.google_tts import GoogleCloudTTSProvider
from app.services.voice.providers.murf import MurfVoiceProvider
from app.services.voice.providers.openai_tts import OpenAITTSProvider

__all__ = [
    "AzureSpeechProvider",
    "CartesiaVoiceProvider",
    "EdgeTTSProvider",
    "ElevenLabsProvider",
    "FishAudioProvider",
    "GoogleCloudTTSProvider",
    "MurfVoiceProvider",
    "OpenAITTSProvider",
]
