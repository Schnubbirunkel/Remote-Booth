## Remote Booth 1.10.0

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.10.0` (amd64, arm64)

### Video im Editor / Video in the editor
- **Das Videobild hat drei feste Größen: Klein, Mittel, Groß.** Zeitachse und Spuren bleiben immer sichtbar.
  **The video picture has three fixed sizes: small, medium, large.** Timeline and tracks always stay visible.
- **Eingefügte Bilder und Videos lassen sich im Bild verschieben und in der Größe ändern.** Im Bild ziehen zum Verschieben, an den Ecken für die Größe. Dahinter läuft die Kamera weiter. Vorschau und Export stimmen überein.
  **Inserted pictures and videos can be moved and resized in the picture.** Drag to move, drag the corners to resize. The camera keeps running behind them. Preview and export match.
- Ohne brauchbares Video in der Aufnahme bleibt das Videofenster ganz weg.
  Without a usable video in the recording, the video window does not appear at all.

### Export
- **Speicherort wählbar: im Exportordner auf dem Server oder als Download auf diesem Computer.** Gilt für Ton und Video.
  **Choose where to save: in the export folder on the server or as a download on this computer.** Works for audio and video.
- **Video rendert schneller**, wenn der Prozessor encodiert: Einzelne Kameras gehen ohne Umweg in den Encoder, und die Zahl paralleler Abschnitte richtet sich nach gemessener Leistung statt nach der Kernzahl, die der Browser nennt. Der Dialog zeigt, was gerade am längsten dauert.
  **Video renders faster** when the processor encodes: single cameras go straight into the encoder, and the number of parallel sections follows measured speed instead of the core count the browser reports. The dialog shows what currently takes the longest.
