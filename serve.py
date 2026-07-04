"""
Servidor local para el Visualizador Electoral.
Uso: python serve.py
Abre http://localhost:3000
Requiere Electoral-Service corriendo en localhost:8000
"""
import http.server
import socketserver

PORT = 3000

class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

with socketserver.TCPServer(("", PORT), Handler) as httpd:
    print(f"\n  Visualizador Electoral")
    print(f"  http://localhost:{PORT}\n")
    print(f"  Ctrl+C para detener\n")
    httpd.serve_forever()
