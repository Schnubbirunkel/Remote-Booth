## Remote Booth 1.8.1

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.8.1` (amd64, arm64)

### Transkription erfasst wieder alles / Transcription captures everything again
- **Fehlende Sätze werden erkannt und nachgeholt.** Manche Server geben bei längeren Stücken nur einen Teil des Textes zurück, zum Beispiel nur den letzten Satz. Remote Booth vergleicht das Ergebnis jetzt mit der hörbaren Sprache und fragt fehlende Stellen in kürzeren Stücken und mit einfacherer Anfrage erneut ab.
  **Missing sentences are detected and fetched again.** Some servers return only part of the text for longer pieces, for example just the last sentence. Remote Booth now compares the result with the audible speech and asks again for missing passages in shorter pieces and with a simpler request.
- Bleibt ein Transkript trotzdem unvollständig, steht im Fenster „Transkribieren“, wie viel Prozent erkannt wurden.
  If a transcript still stays incomplete, the “Transcribe” dialog shows what percentage was recognised.
