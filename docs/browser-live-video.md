# JARVIS live browser video

Rebuild the worker, API and frontend together. The worker image installs PulseAudio and FFmpeg only when INSTALL_PLAYWRIGHT is enabled. No ports, new secrets or database migrations are required. To disable live capture, set JARVIS_LIVE_VIDEO=0 on the worker and recreate it. Start a fresh local Chromium session after any change.

The Docker worker keeps the latest Chromium CDP frame in memory and sends it through FFmpeg at a target of 20 fps. Static tabs repeat their last frame. The worker creates a private PulseAudio sink per session and captures its monitor. No microphone permission is needed. H.264 baseline and AAC are muxed into fragmented MP4. The viewer pulls one authenticated HTTP stream over the existing proxy and feeds MediaSource. This design works over the existing HTTPS tunnel. Expect some interaction delay from encoding, transport and buffering.

Video is on demand. Redis Pub/Sub carries transient base64-encoded MP4 bytes with a random viewer token. One viewer can hold the short renewable lease for a session. The worker stops encoding after viewer loss or lease expiry. No video is persisted by the media path. Existing job evidence and fallback screenshot features are separate. While live, only state, review data and steps are polled. Hosted browsers and unsupported clients use the previous image preview. Close any competing viewer and retry after eight seconds if the lease is busy.

## Verify in staging

1. Run the backend live media tests with FFmpeg and ffprobe installed. The synthetic encoder test replaces only the audio input with a 440 Hz sine wave and exercises real encoding and decoding. CI without the binaries skips that test.
2. Open a new Docker Chromium session from Browser. Use a trusted test page with motion, a clock and a user-triggered tone. In Take Over mode click Play on the remote page, then select Enable sound in JARVIS. Confirm animation, sound, volume, mute, fullscreen and pointer alignment. Verify a long-lived video/mp4 response and metadata-only polling in developer tools.
3. Compare audio and video at start and after one minute. Check actual interaction delay, CPU and memory on the target machine. Do not enable more concurrent sessions until capacity has been measured.
4. Interrupt transport, retry, switch sessions, log out and stop the session. Check that encoding stops, the audio sink is removed on session end and old audio never plays in a new session. Check unauthorized requests and a second viewer. Do not use real applications or private data during this test.
5. Check cloud provider fallback and disabled mode. If playback fails, check the worker image for the PulseAudio null sink module, FFmpeg pulse input and libx264, the client's MediaSource codec support and any proxy response buffering. The source site may independently require a playback gesture or restrict protected media.
