## Remote Booth 1.4.0

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.4.0` (amd64, arm64)

### Videoaufnahme ohne Hardware-Encoder / Video recording without a hardware encoder
- Neuer Schalter **„Auf der CPU encodieren“** für Geräte ohne nutzbaren Hardware-Encoder, zum Beispiel Linux mit Nvidia-Karte. Jede Person entscheidet selbst, ab Werk ist er aus. Höchstens 1080p mit 30 fps. Gibt es einen Hardware-Encoder, wird weiter dieser benutzt.
  New switch **“Encode on the CPU”** for devices without a usable hardware encoder, such as Linux with an Nvidia card. Everyone decides for themselves, off by default. 1080p at 30 fps at most. If there is a hardware encoder, it is still used.
- Unter Linux ist der Hardware-Encoder in Chrome, Edge und Brave ab Werk aus. Der Hinweis im Vorraum zeigt jetzt den passenden Startbefehl zum Kopieren (Intel und AMD) oder sagt, dass es mit Nvidia derzeit nicht geht.
  On Linux, Chrome, Edge and Brave ship with the hardware encoder turned off. The lobby now shows the matching start command to copy (Intel and AMD) or says that it does not currently work with Nvidia.
