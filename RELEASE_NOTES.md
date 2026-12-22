## Remote Booth 1.8.3

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.8.3` (amd64, arm64)

### Aufnahme / Recording
- **Unterbrochene Aufnahmen werden abgeschlossen.** Wurde der Tab während der Aufnahme neu geladen oder stürzte ab, galt die Spur für immer als „Upload läuft“. Jetzt wird sie beim nächsten Öffnen des Raums fertig hochgeladen.
  **Interrupted recordings are completed.** If the tab was reloaded or crashed while recording, the track stayed “uploading” forever. It is now finished the next time the room is opened.
- **Voller Browser-Speicher kostet keinen Ton mehr.** Die Aufnahme läuft weiter, wird direkt hochgeladen, und du bekommst einen Hinweis. Vorher ging der Rest ohne Meldung verloren.
  **A full browser storage no longer loses audio.** The recording continues, is uploaded directly and you are told. Before, the rest was lost silently.
- Wird die Aufnahme beendet, während sie bei jemandem noch startet, läuft sie dort nicht mehr unbemerkt weiter.
  If a recording is stopped while it is still starting for someone, it no longer keeps running there unnoticed.
- Die Startzeit einer Spur stimmt auch, wenn der Rechner seit dem Öffnen der Seite im Ruhezustand war.
  The start time of a track is correct even if the computer has slept since the page was opened.

### Editor und Export / Editor and export
- **Einzelspuren mit gleichem Namen überschreiben sich beim Export nicht mehr**, sie werden nummeriert.
  **Single tracks with the same name no longer overwrite each other on export**, they are numbered.
- Schnitte ganz nah an einer Clip-Kante lassen keine Reste und Überlappungen mehr zurück.
  Cuts very close to a clip edge no longer leave remnants or overlaps.
- War der Editor offen, während noch hochgeladen wurde, und dann geschlossen, fehlt das Ende der Aufnahme beim nächsten Öffnen nicht mehr.
  If the editor was opened during an upload and then closed, the end of the recording is no longer missing the next time.
- Marker rücken mit, wenn ausgewählte Clips aus allen Spuren geschnitten werden.
  Markers move along when selected clips are cut from all tracks.
- Während der Wiedergabe duplizierte oder wiederhergestellte Spuren laufen sofort über Effekte und Lautstärke.
  Tracks duplicated or restored during playback use their effects and volume right away.

### Server
- Ungültige Anfragen oder Nachrichten und ein nicht beschreibbarer Exportordner bringen den Server nicht mehr zum Absturz.
  Invalid requests or messages and an export folder that cannot be written no longer crash the server.
