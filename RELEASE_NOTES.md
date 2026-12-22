## Remote Booth 1.8.2

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.8.2` (amd64, arm64)

### Scrollen und Übersicht im Editor / Scrolling and overview in the editor
- **Das Mausrad bewegt über den Spuren immer die Zeitachse**, auch wenn das Video offen ist und nicht alle Spuren ins Bild passen. Über den Spurköpfen links scrollt es die Spuren. Auch über der Zeile „Kamera“ funktioniert es jetzt.
  **Over the tracks the mouse wheel always moves the timeline**, even when the video is open and not all tracks fit. Over the track headers on the left it scrolls the tracks. It now works over the “Camera” row too.
- **Die Ansicht springt beim Abspielen nicht mehr zurück**, wenn du selbst gescrollt hast. Sie läuft wieder mit, sobald der Abspielkopf zu sehen ist, du eine Stelle anklickst oder neu startest.
  **The view no longer jumps back during playback** after you have scrolled. It follows again once the playhead is visible, you click a position or restart playback.
- **Der Rahmen in der Übersicht lässt sich auch dann verschieben, wenn er schmal ist.** Vorher änderte das Ziehen dabei den Zoom. Bei „Alles“ bleibt er stehen, und rechts vom Ende gibt es weniger Leerraum.
  **The frame in the overview can be moved even when it is narrow.** Dragging it used to change the zoom. With “All” it stays still, and there is less empty space after the end.
- In der Textansicht springt ein Klick in die Übersicht zur passenden Stelle im Text.
  In the text view, clicking the overview jumps to the matching place in the text.
- Der Zoomregler behält die Stelle im Blick, und der senkrechte Scrollbalken stimmt auch nach dem Ein- und Ausblenden des Videos.
  The zoom slider keeps your place, and the vertical scrollbar stays correct after showing or hiding the video.
