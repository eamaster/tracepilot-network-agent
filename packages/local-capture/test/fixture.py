"""Write a deterministic offline capture. Uses documentation-only IPv4 addresses."""
import socket
import struct
import sys

def block(kind, data):
    length = 12 + len(data)
    return struct.pack('<II', kind, length) + data + struct.pack('<I', length)

client, server = '192.0.2.10', '192.0.2.20'
def ip(proto, data, reverse=False):
    a,b = (server,client) if reverse else (client,server)
    return (bytes.fromhex('0000000000020000000000010800') +
            struct.pack('!BBHHHBBH4s4s', 0x45,0,20+len(data),1,0,64,proto,0,socket.inet_aton(a),socket.inet_aton(b)) + data)

def dns(reply):
    question = b'\x07example\x04test\0'+struct.pack('!HH',1,1)
    body = struct.pack('!6H', 42, 0x8180 if reply else 0x100, 1, int(reply), 0, 0)+question
    if reply:
        body += struct.pack('!HHHIH',0xc00c,1,1,60,4)+socket.inet_aton(server)
    ports = (53,50100) if reply else (50100,53)
    return ip(17,struct.pack('!4H',*ports,len(body)+8,0)+body,reply)

def tcp(port,flags,reverse=False,payload=b''):
    sport,dport = (443,port) if reverse else (port,443)
    seq = (100 if reverse else 10)+(0 if flags & 2 else 1)
    ack = (11 if reverse else 101) if flags & 16 else 0
    head=struct.pack('!HHIIHHHH',sport,dport,seq,ack,(5<<12)|flags,4096,0,0)
    return ip(6,head+payload,reverse)

frames=[dns(False),dns(True),tcp(51000,2),tcp(51000,2),tcp(51000,2),
        tcp(51001,2),tcp(51001,20,True),tcp(51002,2),tcp(51002,18,True),
        tcp(51002,16),tcp(51002,24,True,bytes.fromhex('15030300020228'))]
with open(sys.argv[1],'wb') as f:
    f.write(block(0x0a0d0d0a,struct.pack('<IHHq',0x1a2b3c4d,1,0,-1)))
    f.write(block(1,struct.pack('<HHI',1,0,65535)))
    for index,data in enumerate(frames):
        micros=(1700000000+index)*1000000
        f.write(block(6,struct.pack('<IIIII',0,micros>>32,micros&0xffffffff,len(data),len(data))+data+b'\0'*(-len(data)%4)))
