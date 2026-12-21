## Remote Booth 1.8.0

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.8.0` (amd64, arm64)

### Bildblenden zu den Ton-Fades / Picture fades follow audio fades
- **Ein Fade-out im Ton blendet das Bild nach Schwarz aus, ein Fade-in aus Schwarz wieder ein**, mit derselben Länge, in Vorschau und Export.
  **An audio fade-out fades the picture to black, a fade-in brings it back from black**, with the same length, in preview and export.
- Spricht daneben noch jemand oder läuft Musik weiter, bleibt das Bild hell. Musik unter dem Gespräch blendet das Bild also nicht aus.
  If someone keeps talking or music keeps playing alongside, the picture stays bright. Music under the conversation does not fade the picture.
- Das Ein- und Ausblenden aus den Export-Einstellungen gilt im exportierten Video auch für das Bild.
  The fade-in and fade-out from the export settings also apply to the picture in the exported video.
