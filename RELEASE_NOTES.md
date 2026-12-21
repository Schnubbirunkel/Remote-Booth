## Remote Booth 1.4.2

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.4.2` (amd64, arm64)

### Text und Ton laufen wieder zusammen / Text and audio are in sync
- **Wortzeiten werden jetzt am Ton geprüft.** Manche Anbieter, vor allem eigene Server, liefern keine oder falsche Wortzeiten. Der Text lief dann dem Ton davon und beim Löschen wurden andere Wörter geschnitten. Remote Booth erkennt das jetzt, transkribiert in kurzen Sätzen und richtet jedes Wort am Ton aus.
  **Word times are now checked against the audio.** Some providers, especially custom servers, return no word times or wrong ones. The text then ran ahead of the audio and deleting cut different words. Remote Booth now detects this, transcribes in short phrases and aligns every word with the audio.
- Vorhandene Transkripte bitte einmal neu erstellen: In der Textansicht erscheint dafür der Knopf **„Wortzeiten korrigieren …“**. Schnitte bleiben erhalten.
  Please redo existing transcripts once: the text view shows the button **“Fix word times …”** for this. Your cuts stay.
