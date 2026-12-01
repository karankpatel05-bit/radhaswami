"""Standalone Windows Desktop Launcher for Radhaswami Weighbridge.

Packages the 100% offline web application into a single Windows .exe
with zero external interpreters (no Python/Node required on target PC).
"""

import base64
import functools
import http.server
import os
import socketserver
import subprocess
import sys
import threading
import webbrowser
from pathlib import Path

APP_TITLE = "Radhaswami Computerised Weighbridge"
DEFAULT_PORT = 18475


def get_web_root() -> Path:
    """Resolve bundled web assets directory (PyInstaller or local checkout)."""
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        bundled = Path(sys._MEIPASS) / "web_assets"
        if bundled.exists():
            return bundled
    return Path(__file__).resolve().parent.parent


def get_storage_dir() -> Path:
    """Return persistent app data directory for WebView2 localStorage/IndexedDB."""
    base = Path(os.environ.get("LOCALAPPDATA") or Path.home())
    data_dir = base / "RadhaswamiWeighbridge" / "WebView2Data"
    data_dir.mkdir(parents=True, exist_ok=True)
    return data_dir


def get_downloads_dir() -> Path:
    """Return the user's Downloads folder."""
    downloads = Path.home() / "Downloads"
    downloads.mkdir(parents=True, exist_ok=True)
    return downloads


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    """Static file handler that avoids writing noisy logs to stdout/stderr."""

    def log_message(self, format, *args):  # noqa: A002
        return


class ReusableTCPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def start_local_server(web_root: Path):
    """Start local HTTP server on fixed origin port so storage persists."""
    handler = functools.partial(QuietHandler, directory=str(web_root))
    try:
        server = ReusableTCPServer(("127.0.0.1", DEFAULT_PORT), handler)
        port = DEFAULT_PORT
    except OSError:
        server = ReusableTCPServer(("127.0.0.1", 0), handler)
        port = server.server_address[1]

    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


class DesktopBridge:
    """JS bridge exposed as window.pywebview.api for saving ZIP exports."""

    def save_base64_file(self, base64_data: str, filename: str) -> str:
        safe_name = os.path.basename(filename or "WeighBill.zip")
        target = get_downloads_dir() / safe_name
        raw = base64.b64decode(base64_data)
        target.write_bytes(raw)
        return str(target)


def launch_browser_fallback(url: str):
    """Fallback if Edge WebView2 runtime is unavailable on legacy Windows."""
    edge_paths = [
        Path(os.environ.get("ProgramFiles(x86)", "")) / "Microsoft/Edge/Application/msedge.exe",
        Path(os.environ.get("ProgramFiles", "")) / "Microsoft/Edge/Application/msedge.exe",
        Path(os.environ.get("ProgramFiles", "")) / "Google/Chrome/Application/chrome.exe",
    ]
    for browser_exe in edge_paths:
        if browser_exe.is_file():
            proc = subprocess.Popen([str(browser_exe), f"--app={url}"])
            proc.wait()
            return
    webbrowser.open(url)
    # Keep tiny tkinter window open while browser session is active
    try:
        import tkinter as tk
        root = tk.Tk()
        root.title(APP_TITLE)
        root.geometry("380x130")
        tk.Label(
            root,
            text=f"{APP_TITLE}\n\nRunning locally at {url}\nClose this window when finished.",
            pady=18,
        ).pack()
        root.mainloop()
    except Exception:
        pass


def main():
    web_root = get_web_root()
    server, port = start_local_server(web_root)
    url = f"http://127.0.0.1:{port}/index.html"

    try:
        import webview

        bridge = DesktopBridge()
        webview.create_window(
            APP_TITLE,
            url,
            width=1200,
            height=820,
            min_size=(840, 600),
            js_api=bridge,
        )
        webview.start(
            private_mode=False,
            storage_path=str(get_storage_dir()),
        )
    except Exception:
        launch_browser_fallback(url)
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
