## Remote Booth 1.11.1

**Docker image:** `ghcr.io/schnubbirunkel/remote-booth:1.11.1` (amd64, arm64)

### Übergang vom Intro in die Kamera / Transition from intro to camera
- **Behoben: Das Bild wurde beim Übergang kurz schwarz**, wenn ein Sprecher unter dem Intro-Bild einblendete. Jeder Fade wirkt jetzt nur auf das Bild der eigenen Spur: Das Intro-Bild bleibt stehen und geht erst mit dem Fade-out der Musik in die Kamera über.
  **Fixed: the picture briefly turned black during the transition** when a speaker faded in underneath the intro picture. Each fade now only affects the picture of its own track: the intro picture stays and dissolves into the camera with the music's fade-out.
