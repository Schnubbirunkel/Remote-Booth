## Remote Booth 1.12.0

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.12.0` (amd64, arm64)

### Schnellerer Video-Export über langsame Leitungen / Faster video export over slow connections
- **Jede Stelle der Aufnahmen wird möglichst nur einmal geladen**, und der Upload des fertigen Bildes muss nicht mehr hinter den Downloads warten. Das hilft vor allem, wenn du den Editor über das Internet öffnest, zum Beispiel über Cloudflare.
  **Each part of the recordings is loaded only once where possible**, and the upload of the finished picture no longer queues behind the downloads. This helps most when you open the editor over the internet, for example through Cloudflare.
- **„Auf diesem Computer, als Download“ lädt das Bild nicht mehr hoch:** Das Video entsteht komplett auf deinem Rechner, der Server liefert nur den Ton. Kapitelmarken stehen nur in Videos aus dem Exportordner. Reicht der Speicher des Browsers nicht, läuft der Export wie bisher über den Server.
  **"On this computer, as a download" no longer uploads the picture:** the video is finished entirely on your computer, the server only supplies the sound. Chapter marks are only written to videos in the export folder. If the browser's storage is too small, the export runs through the server as before.
- Die Geschwindigkeit im Dialog zeigt die letzten 20 Sekunden statt des Durchschnitts seit dem Start.
  The speed in the dialog shows the last 20 seconds instead of the average since the start.
- Ohne HTTPS sagt der Editor jetzt, warum der Video-Export nicht geht, statt den Browser für ungeeignet zu erklären.
  Without HTTPS the editor now says why video export is unavailable instead of calling the browser unsuitable.
