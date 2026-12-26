## Remote Booth 1.13.0

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.13.0` (amd64, arm64)

### HTTPS im Heimnetz ohne Einrichtung / HTTPS in your home network without setup
- **`https://<server-ip>:8090` funktioniert jetzt direkt.** Derselbe Port nimmt HTTP und HTTPS an, ein Cloudflare-Tunnel auf `http://…:8090` läuft unverändert weiter. Kamera, Mikrofon und Video-Export gehen damit auch über die lokale Adresse, ohne Umweg über das Internet.
  **`https://<server-ip>:8090` now works directly.** The same port accepts HTTP and HTTPS, and a Cloudflare tunnel to `http://…:8090` keeps working unchanged. Camera, microphone and video export now also work through the local address, without the detour over the internet.
- Das Zertifikat ist selbst ausgestellt, deshalb warnt der Browser. „Erweitert“ und „Weiter“ wählen; Chrome und Brave merken sich das etwa eine Woche.
  The certificate is self-signed, so the browser shows a warning. Choose “Advanced” and “Proceed”; Chrome and Brave remember this for about a week.
- Wer die Startseite über HTTP öffnet, kommt mit „Zu HTTPS wechseln“ direkt auf die sichere Adresse.
  If you open the start page over HTTP, “Switch to HTTPS” takes you to the secure address.
