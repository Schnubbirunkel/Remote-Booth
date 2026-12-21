## Remote Booth 1.3.1

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.3.1` (amd64, arm64)

### Videoaufnahme / Video recording
- **Hardware-Encoder werden zuverlässiger erkannt.** Bisher wurde nur eine einzige Einstellung (variable Bitrate) abgefragt, die viele Encoder nicht anbieten. Jetzt werden auch konstante Bitrate und weitere Varianten geprüft.
  **Hardware encoders are detected more reliably.** Previously only one setting (variable bitrate) was tried, which many encoders do not offer. Constant bitrate and further variants are now checked too.
- **Klarer Schalter „Video aufnehmen“** im Vorraum, in den Einstellungen und im Menü „Mehr“ im Studio. Die Auflösung erscheint erst, wenn er an ist.
  **A clear “Record video” switch** in the lobby, the settings and the “More” menu in the studio. The resolution only appears once it is on.
- **„Meine Kamera aufnehmen“**: Jede Person kann die Aufnahme der eigenen Kamera abschalten. Der Ton wird weiter aufgenommen.
  **“Record my camera”**: everyone can turn off recording of their own camera. Audio is still recorded.
- Findet der Browser keinen Hardware-Encoder, steht jetzt dabei, was zu tun ist (auch für Brave).
  If the browser finds no hardware encoder, the message now says what to do (also for Brave).
