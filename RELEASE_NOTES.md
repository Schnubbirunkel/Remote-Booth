## Remote Booth 1.1.0

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.1.0` (amd64, arm64)

### Optionale Videoaufnahme / Optional video recording
- Der Host kann pro Raum **„Video mit aufnehmen“** einschalten (Vorraum oder Geräte-Einstellungen). Standard ist aus, Gäste sehen einen Hinweis, bevor sie beitreten.
  The host can turn on **“Record video too”** per room (lobby or device settings). Off by default; guests see a notice before joining.
- Drei Auflösungen (720p, 1080p, 4K) und drei Qualitätsstufen (Standard, Hoch, Maximal), unabhängig von der Auflösung im Call.
  Three resolutions (720p, 1080p, 4K) and three quality levels (standard, high, maximum), independent of the call resolution.
- Encodiert wird lokal bei jeder Person mit dem **Hardware-Encoder (H.264)**. Ohne Hardware-Encoder wird nur der Ton aufgenommen, es gibt kein Ausweichen auf die CPU. Der Server encodiert kein Video.
  Encoding happens on each person's device with the **hardware encoder (H.264)**. Without one, only audio is recorded; there is no CPU fallback. The server does not encode video.
- Pro Person entsteht ein MP4 mit synchroner eigener Tonspur, herunterladbar auf der Startseite. Videos werden getrennt vom Ton hochgeladen und bremsen ihn nicht.
  One MP4 per person with their own audio in sync, downloadable on the dashboard. Video uploads run separately and never hold up audio.
