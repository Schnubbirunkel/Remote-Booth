## Remote Booth 1.8.4

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.8.4` (amd64, arm64)

### Warnung bei Mikrofonausfall / Microphone loss warning
- **Fällt ein Mikrofon aus, sehen es alle im Raum.** Die betroffene Person bekommt einen dauerhaften Hinweis, die anderen sehen ihn auf deren Kachel und bei laufender Aufnahme zusätzlich als Meldung. Kurze Aussetzer unter 2 Sekunden lösen nichts aus.
  **If a microphone is lost, everyone in the room sees it.** The person affected gets a permanent notice, the others see it on their tile and, while recording, as a message too. Short dropouts under 2 seconds are ignored.
- **Zwischen zwei Aufnahmen verbindet sich das Mikrofon von selbst neu**, sobald es wieder da ist. In einer laufenden Aufnahme geht das nicht, dafür die Aufnahme beenden und neu starten.
  **Between recordings the microphone reconnects by itself** once it is available again. This is not possible during a recording, so stop it and start again.
