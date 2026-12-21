## Remote Booth 1.2.0

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.2.0` (amd64, arm64)

### Text-Editing und KI, alles optional / Text editing and AI, all optional
- **Textansicht im Editor** (Taste **T**): Wörter löschen schneidet die Aufnahme. Tonspuren und Text arbeiten am selben Schnitt, du kannst jederzeit wechseln, auch während der Wiedergabe.
  **Text view in the editor** (key **T**): deleting words cuts the recording. Tracks and text share the same edit, switch at any time, even during playback.
- Jede Spur wird einzeln transkribiert, Sprecher werden nie vermischt. Übersprechen wird ausgeblendet.
  Every track is transcribed separately, speakers are never mixed up. Crosstalk is hidden.
- **Assistent**: Pausen schneiden (ohne KI), Füllwörter finden, KI-Schnittvorschläge zum Prüfen, Kapitel. Kapitel stehen auch in der exportierten MP3.
  **Assistant**: cut pauses (no AI), find filler words, AI cut suggestions to review, chapters. Chapters are also written into the exported MP3.
- **Eigene KI** unter Einstellungen → KI: OpenAI, Groq, ElevenLabs, Deepgram, Mistral, Anthropic, Google Gemini oder ein eigener OpenAI-kompatibler Server. Ohne Einrichtung wird nichts gesendet.
  **Your own AI** under Settings → AI: OpenAI, Groq, ElevenLabs, Deepgram, Mistral, Anthropic, Google Gemini or your own OpenAI-compatible server. Nothing is sent until you set it up.
- OpenAI schaltet `whisper-1` am 26.02.2027 ab. Der Nachfolger liefert keine Wortzeiten, sie werden dann geschätzt. Groq, ElevenLabs und Deepgram liefern genaue Wortzeiten.
  OpenAI shuts down `whisper-1` on 26 Feb 2027. Its successor has no word times, so they will be estimated. Groq, ElevenLabs and Deepgram deliver exact word times.
