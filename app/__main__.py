import json
import os
import socket
import threading
import time
import urllib.request
import webbrowser

import uvicorn

from . import VERSION


def _port_belegt(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def _anfrage(url: str, methode: str = "GET"):
    # Kein Proxy für localhost (Firmen-Proxy würde sonst dazwischenfunken)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    req = urllib.request.Request(url, method=methode, data=b"" if methode == "POST" else None)
    with opener.open(req, timeout=3) as r:
        return json.loads(r.read().decode("utf-8"))


def _alte_instanz_beenden(port: int) -> bool:
    """Prüft, ob auf dem Port schon eine App läuft, und beendet sie wenn möglich.
    Gibt True zurück, wenn der Port danach frei ist."""
    if not _port_belegt(port):
        return True
    basis = f"http://127.0.0.1:{port}"
    try:
        v = _anfrage(basis + "/api/status").get("version", "unbekannt (alt)")
    except Exception:
        v = None
    if v is None:
        print(f"  ! Port {port} ist durch ein anderes Programm belegt.")
        return False
    print(f"  ! Es läuft bereits eine App-Instanz (Version {v}). Sie wird beendet ...")
    try:
        _anfrage(basis + "/api/beenden", "POST")
    except Exception:
        pass
    for _ in range(20):
        time.sleep(0.25)
        if not _port_belegt(port):
            print("    Alte Instanz beendet.")
            return True
    print("    Die alte Instanz kann sich nicht selbst beenden (zu alte Version).")
    print("    Bitte das alte schwarze Fenster schliessen oder im Task-Manager 'python.exe' beenden.")
    return False


if __name__ == "__main__":
    port = int(os.environ.get("VNCH_PORT", "8765"))
    if not _alte_instanz_beenden(port):
        alt = port
        port = next((p for p in range(port + 1, port + 20) if not _port_belegt(p)), port + 1)
        print(f"    Diese Version startet deshalb auf Port {port} statt {alt}.")
    url = f"http://127.0.0.1:{port}"
    print(f"\n  VNCH Matching-Korrektur (Version {VERSION}) läuft auf {url}\n  (Beenden mit Ctrl+C oder Fenster schliessen)\n")
    if os.environ.get("VNCH_KEIN_BROWSER") != "1":
        threading.Timer(2.0, lambda: webbrowser.open(url)).start()
    uvicorn.run("app.main:app", host="127.0.0.1", port=port, log_level="warning")
