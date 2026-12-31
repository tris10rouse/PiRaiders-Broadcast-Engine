# A stand-in for the switcher: one plain TCP sender, told what to do on stdin, one answer per line.
# It does not look whether the other end has closed, as a simple device doesn't.
import socket, sys, time
s = None
def connect(host, port):
    global s
    s = socket.socket(); s.settimeout(3); s.connect((host, int(port)))
for line in sys.stdin:
    what, _, rest = line.rstrip('\n').partition(' ')
    try:
        if what == 'connect': connect(*rest.split())
        elif what == 'send': s.sendall(rest.encode().decode('unicode_escape').encode('latin1'))
        elif what == 'read':
            s.settimeout(float(rest)); data = b''
            try:
                while True:
                    part = s.recv(4096)
                    if not part: data += b'<closed>'; break
                    data += part
            except socket.timeout: pass
            print(repr(data), flush=True); continue
        elif what == 'close': s.close()
        elif what == 'hold': globals().setdefault('held', []).append(s)
        print('ok', flush=True)
    except Exception as e: print(type(e).__name__, flush=True)
