import os
import threading
import webbrowser

import uvicorn

if __name__ == "__main__":
    port = int(os.environ.get("VNCH_PORT", "8765"))
    url = f"http://127.0.0.1:{port}"
    print(f"\n  VNCH Matching-Korrektur läuft auf {url}\n  (Beenden mit Ctrl+C)\n")
    if os.environ.get("VNCH_KEIN_BROWSER") != "1":
        threading.Timer(2.0, lambda: webbrowser.open(url)).start()
    uvicorn.run("app.main:app", host="127.0.0.1", port=port, log_level="warning")
