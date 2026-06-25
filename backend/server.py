import os
import sys
import json
import time
import socket
import struct
import argparse
import asyncio
from concurrent.futures import ThreadPoolExecutor

import tornado.web
import tornado.websocket
import tornado.ioloop
import tornado.iostream
from tornado.tcpserver import TCPServer
from tornado.tcpclient import TCPClient

# IP Messenger Command Constants
IPMSG_NOOPERATION = 0
IPMSG_BR_ENTRY = 1
IPMSG_BR_EXIT = 2
IPMSG_ANSENTRY = 3
IPMSG_BR_ABSENCE = 4
IPMSG_SENDMSG = 32
IPMSG_RECVMSG = 33
IPMSG_READMSG = 48
IPMSG_DELMSG = 49
IPMSG_ANSREADMSG = 50
IPMSG_GETFILEDATA = 96
IPMSG_RELEASEFILES = 97

# Custom Command for Member Master
IPMSG_MASTER_PEERLIST = 112

# Option Flags
IPMSG_SENDCHECKOPT = 0x00000100
IPMSG_SECRETOPT = 0x00000200
IPMSG_BROADCASTOPT = 0x00000400
IPMSG_MULTICASTOPT = 0x00000800
IPMSG_READCHECKOPT = 0x00002000
IPMSG_FILEATTACHOPT = 0x00200000
IPMSG_UTF8OPT = 0x00800000
IPMSG_CAPUTF8OPT = 0x01000000

# File Types
IPMSG_FILE_REGULAR = 0x00000001

# Helper for local IP detection
def get_local_ips():
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        main_ip = s.getsockname()[0]
        s.close()
        ips.append(main_ip)
    except Exception:
        pass
    
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None):
            if info[0] == socket.AF_INET:
                ip = info[4][0]
                if ip not in ips and not ip.startswith("127."):
                    ips.append(ip)
    except Exception:
        pass
        
    if not ips:
        ips = ["127.0.0.1"]
    return ips

def get_broadcast_addresses():
    broadcasts = ["255.255.255.255"]
    for ip in get_local_ips():
        if ip != "127.0.0.1":
            parts = ip.split(".")
            if len(parts) == 4:
                parts[3] = "255"
                subnet_broadcast = ".".join(parts)
                if subnet_broadcast not in broadcasts:
                    broadcasts.append(subnet_broadcast)
    return broadcasts

class ServerApp:
    def __init__(self, port=2425):
        self.port = port
        self.ws_clients = set()
        self.peers = {}  # key: "ip:port", value: peer info dict
        self.shared_files = {}  # key: "(packet_id, file_id)", value: file metadata
        self.active_transfers = {}  # key: file_id, value: transfer details
        self.master_registry = {}  # key: "ip:port", value: peer details (for Master mode)
        self.executor = ThreadPoolExecutor(max_workers=4)
        
        # Paths
        self.base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        self.config_path = os.path.join(self.base_dir, "config.json")
        self.history_path = os.path.join(self.base_dir, "chat_history.json")
        self.downloads_dir = os.path.join(self.base_dir, "downloads")
        self.shared_dir = os.path.join(self.base_dir, "shared")
        
        os.makedirs(self.downloads_dir, exist_ok=True)
        os.makedirs(self.shared_dir, exist_ok=True)
        
        self.load_config()
        self.load_history()
        
    def load_config(self):
        default_config = {
            "username": os.getlogin() if hasattr(os, "getlogin") else "User",
            "hostname": socket.gethostname(),
            "status": "online",  # online, away, busy
            "absence_msg": "Away from desk",
            "broadcast_ips": ["255.255.255.255"],
            "member_master_ip": "",
            "is_member_master": False,
            "port": self.port
        }
        
        if os.path.exists(self.config_path):
            try:
                with open(self.config_path, "r", encoding="utf-8") as f:
                    self.config = json.load(f)
                # Fill missing keys
                for k, v in default_config.items():
                    if k not in self.config:
                        self.config[k] = v
            except Exception as e:
                print("Error loading config, using defaults:", e)
                self.config = default_config
        else:
            self.config = default_config
            self.save_config()
            
    def save_config(self):
        try:
            with open(self.config_path, "w", encoding="utf-8") as f:
                json.dump(self.config, f, indent=4)
        except Exception as e:
            print("Error saving config:", e)
            
    def load_history(self):
        if os.path.exists(self.history_path):
            try:
                with open(self.history_path, "r", encoding="utf-8") as f:
                    self.history = json.load(f)
            except Exception as e:
                print("Error loading history, starting fresh:", e)
                self.history = []
        else:
            self.history = []
            
    def save_history(self):
        try:
            with open(self.history_path, "w", encoding="utf-8") as f:
                json.dump(self.history, f, indent=4)
        except Exception as e:
            print("Error saving history:", e)

    def add_message_to_history(self, peer_ip, peer_port, username, hostname, direction, text, files=None):
        msg = {
            "id": f"{int(time.time() * 1000)}",
            "peer_ip": peer_ip,
            "peer_port": peer_port,
            "username": username,
            "hostname": hostname,
            "direction": direction, # "sent" or "received"
            "text": text,
            "timestamp": time.time(),
            "read": direction == "sent",
            "files": files or []
        }
        self.history.append(msg)
        # Limit history size to 2000 messages for speed
        if len(self.history) > 2000:
            self.history = self.history[-2000:]
        self.save_history()
        return msg

    def register_shared_file(self, packet_id, file_id, filename, filepath, size):
        # Always use string keys for consistent lookup
        key = f"{str(packet_id)}:{str(file_id)}"
        self.shared_files[key] = {
            "packet_id": str(packet_id),
            "file_id": str(file_id),
            "name": filename,
            "path": filepath,
            "size": size
        }
        print(f"[FILE-REG] Registered shared file: key='{key}' name='{filename}' path='{filepath}' size={size}", flush=True)
        print(f"[FILE-REG] All shared files keys: {list(self.shared_files.keys())}", flush=True)

    def get_shared_file(self, packet_id, file_id):
        key = f"{str(packet_id)}:{str(file_id)}"
        result = self.shared_files.get(key)
        if result:
            print(f"[FILE-LOOKUP] Found file for key='{key}': {result['name']}", flush=True)
        else:
            print(f"[FILE-LOOKUP] NO FILE FOUND for key='{key}'. Available keys: {list(self.shared_files.keys())}", flush=True)
        return result

    def notify_ws(self, data):
        dead_clients = set()
        for client in self.ws_clients:
            try:
                client.write_message(json.dumps(data))
            except Exception:
                dead_clients.add(client)
        self.ws_clients -= dead_clients

# UDP Socket Listener
class UDPManager:
    def __init__(self, server_app):
        self.app = server_app
        self.port = self.app.config.get("port", 2425)
        self.udp_sock = None
        self.udp6_sock = None
        self.setup_sockets()
        
    def setup_sockets(self):
        # IPv4 UDP Socket
        try:
            self.udp_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            self.udp_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                self.udp_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
            except AttributeError:
                pass
            self.udp_sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            self.udp_sock.setblocking(False)
            self.udp_sock.bind(("", self.port))
            
            tornado.ioloop.IOLoop.current().add_handler(
                self.udp_sock.fileno(), self.handle_udp_read, tornado.ioloop.IOLoop.READ
            )
            print(f"Bound IPv4 UDP to port {self.port}")
        except Exception as e:
            print(f"Failed to bind IPv4 UDP on port {self.port}: {e}")

        # IPv6 UDP Socket (optional)
        try:
            self.udp6_sock = socket.socket(socket.AF_INET6, socket.SOCK_DGRAM)
            self.udp6_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                self.udp6_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
            except AttributeError:
                pass
            self.udp6_sock.setblocking(False)
            self.udp6_sock.bind(("::", self.port))
            
            tornado.ioloop.IOLoop.current().add_handler(
                self.udp6_sock.fileno(), self.handle_udp6_read, tornado.ioloop.IOLoop.READ
            )
            print(f"Bound IPv6 UDP to port {self.port}")
        except Exception as e:
            print(f"Failed to bind IPv6 UDP on port {self.port} (IPv6 might be disabled/unsupported): {e}")

    def handle_udp_read(self, fd, events):
        try:
            data, addr = self.udp_sock.recvfrom(65535)
            self.process_packet(data, addr)
        except Exception as e:
            print("Error reading IPv4 UDP packet:", e)

    def handle_udp6_read(self, fd, events):
        try:
            data, addr = self.udp6_sock.recvfrom(65535)
            self.process_packet(data, addr)
        except Exception as e:
            print("Error reading IPv6 UDP packet:", e)

    def process_packet(self, data_bytes, addr):
        # Decode packet (try UTF-8, then fallbacks)
        text = None
        for enc in ("utf-8", "shift_jis", "cp1252", "latin-1"):
            try:
                text = data_bytes.decode(enc)
                break
            except Exception:
                continue
        if text is None:
            text = data_bytes.decode("utf-8", errors="ignore")
            
        # Parse standard IP Messenger header:
        # version:packet_id:username:hostname:command_num:additional_data
        parts = text.split(":", 5)
        if len(parts) < 5:
            return
            
        version = parts[0]
        packet_id = parts[1]
        username = parts[2]
        hostname = parts[3]
        
        try:
            command_num = int(parts[4])
        except ValueError:
            return
            
        additional_data = parts[5] if len(parts) > 5 else ""
        # Strip trailing NULL byte from additional_data if present
        if additional_data.endswith("\x00"):
            additional_data = additional_data[:-1]
            
        command_base = command_num & 0xFF
        is_file_attach = bool(command_num & IPMSG_FILEATTACHOPT)
        is_send_check = bool(command_num & IPMSG_SENDCHECKOPT)
        
        # Log incoming UDP packet
        print(f"Incoming UDP: {addr[0]}:{addr[1]} -> Cmd: {command_num} (base:{command_base}, attach:{is_file_attach}) Data: {additional_data.replace('\x00', '[NULL]').replace('\x07', '[BELL]')}", flush=True)
        
        peer_ip = addr[0]
        peer_port = addr[1]
        peer_key = f"{peer_ip}:{peer_port}"
        
        # Avoid processing packets from our own app instance on the same port
        # but allow loopback discovery if testing on different ports.
        is_self = (peer_ip in ("127.0.0.1", "::1") or peer_ip in get_local_ips()) and peer_port == self.port
        if is_self:
            return
            
        # Peer state management
        status = "online"
        absence_msg = ""
        
        if command_base == IPMSG_BR_ABSENCE:
            status = "away"
            absence_msg = additional_data
            
        # Add or update peer
        if command_base in (IPMSG_BR_ENTRY, IPMSG_ANSENTRY, IPMSG_BR_ABSENCE, IPMSG_SENDMSG):
            self.app.peers[peer_key] = {
                "ip": peer_ip,
                "port": peer_port,
                "username": username,
                "hostname": hostname,
                "status": status,
                "absence_msg": absence_msg,
                "last_seen": time.time()
            }
            # Notify frontend of peer change
            self.app.notify_ws({
                "type": "peers_updated",
                "peers": list(self.app.peers.values())
            })
            
        # Reply to Entry broadcast
        if command_base == IPMSG_BR_ENTRY:
            # Send unicast reply: ANSENTRY
            ans_cmd = IPMSG_ANSENTRY | IPMSG_CAPUTF8OPT | IPMSG_FILEATTACHOPT
            if self.app.config.get("status") == "away":
                ans_cmd |= IPMSG_BR_ABSENCE
                reply_data = self.app.config.get("absence_msg", "")
            else:
                reply_data = self.app.config.get("username")
                
            self.send_udp(peer_ip, peer_port, ans_cmd, reply_data)
            
        # Handle exiting peer
        elif command_base == IPMSG_BR_EXIT:
            if peer_key in self.app.peers:
                del self.app.peers[peer_key]
            self.app.notify_ws({
                "type": "peers_updated",
                "peers": list(self.app.peers.values())
            })
            
        # Handle standard messages
        elif command_base == IPMSG_SENDMSG:
            msg_text = additional_data
            files_meta = []
            
            print(f"[MSG-RECV] SENDMSG from {peer_ip}:{peer_port} user={username} attach={is_file_attach}", flush=True)
            print(f"[MSG-RECV] Raw additional_data repr: {repr(additional_data[:500])}", flush=True)
            
            if is_file_attach:
                # Format: text_body\x00file_id:filename:size_hex:mtime_hex:file_type:\a...
                text_parts = additional_data.split("\x00", 1)
                msg_text = text_parts[0]
                if len(text_parts) > 1:
                    attachments_raw = text_parts[1]
                    print(f"[MSG-RECV] Attachments raw repr: {repr(attachments_raw[:500])}", flush=True)
                    file_entries = attachments_raw.split("\x07")  # \a is bell character, standard separator
                    
                    for entry in file_entries:
                        if not entry.strip() or entry.strip() == ':':
                            continue
                        f_parts = entry.split(":")
                        print(f"[MSG-RECV] File entry parts: {f_parts}", flush=True)
                        if len(f_parts) >= 5:
                            try:
                                fid = f_parts[0].strip()
                                fname = f_parts[1]
                                fsize_str = f_parts[2].strip()
                                fmtime_str = f_parts[3].strip()
                                ftype_str = f_parts[4].strip()
                                
                                fsize = int(fsize_str, 16)
                                fmtime = int(fmtime_str, 16) if fmtime_str else 0
                                # fileattr can be hex (standard) or decimal
                                try:
                                    ftype = int(ftype_str, 16)
                                except ValueError:
                                    ftype = int(ftype_str) if ftype_str else 1
                                
                                files_meta.append({
                                    "id": fid,
                                    "name": fname,
                                    "size": fsize,
                                    "mtime": fmtime,
                                    "type": ftype,
                                    "status": "pending",
                                    "progress": 0
                                })
                                print(f"[MSG-RECV] Parsed file: id={fid} name={fname} size={fsize} type={ftype}", flush=True)
                            except ValueError as e:
                                print(f"[MSG-RECV] Error parsing file attachment entry '{entry}': {e}", flush=True)
                                continue
                else:
                    print(f"[MSG-RECV] File attach flag set but no NULL separator found in data", flush=True)
                                
            # Save to chat history
            msg = self.app.add_message_to_history(
                peer_ip, peer_port, username, hostname, "received", msg_text, files_meta
            )
            msg["packet_id"] = str(packet_id)
            self.app.save_history()
            print(f"[MSG-RECV] Saved message id={msg['id']} packet_id={packet_id} files={len(files_meta)}", flush=True)
            
            # Send notification to WS
            self.app.notify_ws({
                "type": "new_message",
                "message": msg
            })
            
            # Acknowledge receipt if requested
            if is_send_check:
                self.send_udp(peer_ip, peer_port, IPMSG_RECVMSG, packet_id)
                
        # Handle receipt acknowledgment
        elif command_base == IPMSG_RECVMSG:
            ack_packet_id = additional_data
            # Look up sent message with similar packet_id or just update last sent message status
            # For simplicity, we broadcast the receipt status to frontend
            self.app.notify_ws({
                "type": "message_delivered",
                "peer_ip": peer_ip,
                "packet_id": ack_packet_id
            })
            
        # Handle Member Master Peer list pushing
        elif command_base == IPMSG_MASTER_PEERLIST:
            peer_entries = additional_data.split("\a")
            for entry in peer_entries:
                if not entry.strip():
                    continue
                parts = entry.split(":")
                if len(parts) >= 4:
                    try:
                        p_ip = parts[0]
                        p_port = int(parts[1])
                        p_user = parts[2]
                        p_host = parts[3]
                        
                        pk = f"{p_ip}:{p_port}"
                        is_peer_self = (p_ip in ("127.0.0.1", "::1") or p_ip in get_local_ips()) and p_port == self.port
                        if not is_peer_self:
                            self.app.peers[pk] = {
                                "ip": p_ip,
                                "port": p_port,
                                "username": p_user,
                                "hostname": p_host,
                                "status": "online",
                                "absence_msg": "",
                                "last_seen": time.time()
                            }
                    except ValueError:
                        continue
            self.app.notify_ws({
                "type": "peers_updated",
                "peers": list(self.app.peers.values())
            })
            
        # Member Master Mode Handling (Coordination)
        if self.app.config.get("is_member_master", False):
            self.handle_master_coordination(command_base, packet_id, username, hostname, peer_ip, peer_port, additional_data)

    def handle_master_coordination(self, command_base, packet_id, username, hostname, peer_ip, peer_port, additional_data):
        peer_key = f"{peer_ip}:{peer_port}"
        
        if command_base == IPMSG_BR_ENTRY:
            # Register client C
            self.app.master_registry[peer_key] = {
                "ip": peer_ip,
                "port": peer_port,
                "username": username,
                "hostname": hostname,
                "last_seen": time.time()
            }
            print(f"[Master] Registered client {peer_key} ({username}@{hostname})")
            
            # 1. Push all existing peers in registry to the new client
            registry_data = []
            for pk, peer in self.app.master_registry.items():
                if pk != peer_key:
                    registry_data.append(f"{peer['ip']}:{peer['port']}:{peer['username']}:{peer['hostname']}")
            
            if registry_data:
                list_payload = "\a".join(registry_data)
                self.send_udp(peer_ip, peer_port, IPMSG_MASTER_PEERLIST, list_payload)
                
            # 2. Push new client's details to all other registered clients
            c_info = f"{peer_ip}:{peer_port}:{username}:{hostname}"
            for pk, peer in self.app.master_registry.items():
                if pk != peer_key:
                    self.send_udp(peer["ip"], peer["port"], IPMSG_MASTER_PEERLIST, c_info)
                    
        elif command_base == IPMSG_BR_EXIT:
            if peer_key in self.app.master_registry:
                del self.app.master_registry[peer_key]
                print(f"[Master] Unregistered client {peer_key}")
                
            # Send exit notifications by pushing empty status or updating lists?
            # Standard is to let peers timeout, or we can broadcast list updates.
            # Push clean list to remaining peers
            remaining = []
            for pk, peer in self.app.master_registry.items():
                remaining.append(f"{peer['ip']}:{peer['port']}:{peer['username']}:{peer['hostname']}")
                
            list_payload = "\a".join(remaining)
            for pk, peer in self.app.master_registry.items():
                self.send_udp(peer["ip"], peer["port"], IPMSG_MASTER_PEERLIST, list_payload)

    def send_udp(self, ip, port, command, additional_data="", packet_id=None):
        if packet_id is None:
            packet_id = int(time.time() * 1000) % 2147483647
        username = self.app.config.get("username", "User")
        hostname = self.app.config.get("hostname", "Host")
        payload = f"1:{packet_id}:{username}:{hostname}:{command}:{additional_data}"
        data = payload.encode("utf-8", errors="ignore") + b"\x00"
        
        is_ipv6 = ":" in ip
        try:
            if is_ipv6:
                if self.udp6_sock:
                    self.udp6_sock.sendto(data, (ip, port))
            else:
                if self.udp_sock:
                    self.udp_sock.sendto(data, (ip, port))
        except Exception as e:
            print(f"Error sending UDP packet to {ip}:{port}: {e}")

    def broadcast_scan(self):
        # Build targets
        targets = list(self.app.config.get("broadcast_ips", ["255.255.255.255"]))
        
        # Auto discover subnets
        auto = get_broadcast_addresses()
        for ip in auto:
            if ip not in targets:
                targets.append(ip)
                
        # Send packets
        cmd = IPMSG_BR_ENTRY | IPMSG_CAPUTF8OPT | IPMSG_FILEATTACHOPT
        if self.app.config.get("status") == "away":
            cmd |= IPMSG_BR_ABSENCE
            payload = self.app.config.get("absence_msg", "Away")
        else:
            payload = self.app.config.get("username", "User")
            
        for ip in targets:
            self.send_udp(ip, self.port, cmd, payload)
            
        # IPv6 multicast scans
        ipv6_multicasts = ["ff02::1", "ff15::979"]
        for ip in ipv6_multicasts:
            self.send_udp(ip, self.port, cmd, payload)
            
        # Member Master targets
        mm_ip = self.app.config.get("member_master_ip", "").strip()
        if mm_ip:
            self.send_udp(mm_ip, self.port, cmd, payload)

# TCP Server for streaming files (Uploads)
class FileShareTCPServer(TCPServer):
    def __init__(self, server_app, *args, **kwargs):
        self.server_app = server_app
        super().__init__(*args, **kwargs)
        
    async def handle_stream(self, stream, address):
        peer_ip = address[0]
        try:
            # Read TCP packet request header (up to NULL byte)
            data = await stream.read_bytes(4096, partial=True)
            if not data:
                print(f"[TCP-SERVE] Empty data from {peer_ip}, closing", flush=True)
                stream.close()
                return
                
            print(f"[TCP-SERVE] Incoming TCP from {peer_ip}. Raw bytes({len(data)}): {data[:200]}", flush=True)
            print(f"[TCP-SERVE] Raw repr: {repr(data[:200])}", flush=True)
                
            null_idx = data.find(b"\x00")
            if null_idx != -1:
                req_str = data[:null_idx].decode("utf-8", errors="ignore")
            else:
                req_str = data.decode("utf-8", errors="ignore").rstrip()
            
            print(f"[TCP-SERVE] Decoded request string: '{req_str}'", flush=True)
                
            parts = req_str.split(":", 5)
            print(f"[TCP-SERVE] Header parts({len(parts)}): {parts}", flush=True)
            if len(parts) < 6:
                print(f"[TCP-SERVE] Not enough header parts ({len(parts)}), need >= 6. Closing.", flush=True)
                stream.close()
                return
                
            command_num = int(parts[4])
            command_base = command_num & 0xFF
            print(f"[TCP-SERVE] Command: {command_num} (base: {command_base}, expected GETFILEDATA={IPMSG_GETFILEDATA})", flush=True)
            
            if command_base == IPMSG_GETFILEDATA:
                file_info = parts[5].split(":")
                print(f"[TCP-SERVE] File info parts: {file_info}", flush=True)
                if len(file_info) >= 2:
                    req_packet_id_hex = file_info[0].strip("\x00\r\n ")
                    req_file_id_hex = file_info[1].strip("\x00\r\n ")
                    offset_hex = file_info[2].strip("\x00\r\n ") if len(file_info) > 2 else "0"
                    if not offset_hex:
                        offset_hex = "0"
                    
                    print(f"[TCP-SERVE] Parsed hex - packet_id_hex='{req_packet_id_hex}' file_id_hex='{req_file_id_hex}' offset_hex='{offset_hex}'", flush=True)
                    
                    # Normalise hex values to decimal strings
                    try:
                        req_packet_id = str(int(req_packet_id_hex, 16))
                    except ValueError:
                        req_packet_id = req_packet_id_hex
                        
                    try:
                        req_file_id = str(int(req_file_id_hex, 16))
                    except ValueError:
                        req_file_id = req_file_id_hex
                        
                    try:
                        offset = int(offset_hex, 16)
                    except ValueError:
                        offset = 0
                    
                    print(f"[TCP-SERVE] Resolved decimal - packet_id='{req_packet_id}' file_id='{req_file_id}' offset={offset}", flush=True)
                        
                    shared_file = self.server_app.get_shared_file(req_packet_id, req_file_id)
                    if shared_file and os.path.exists(shared_file["path"]):
                        filepath = shared_file["path"]
                        filesize = os.path.getsize(filepath)
                        print(f"[TCP-SERVE] STREAMING file '{filepath}' ({filesize} bytes) from offset {offset}", flush=True)
                        
                        f = open(filepath, "rb")
                        if offset > 0:
                            f.seek(offset)
                            
                        bytes_sent = offset
                        start_time = time.time()
                        last_progress_time = start_time
                        
                        # Streaming file loop
                        while bytes_sent < filesize:
                            chunk = f.read(65536)
                            if not chunk:
                                break
                            await stream.write(chunk)
                            bytes_sent += len(chunk)
                            
                            now = time.time()
                            if now - last_progress_time > 0.4 or bytes_sent == filesize:
                                progress = int((bytes_sent / filesize) * 100)
                                speed = (bytes_sent - offset) / (now - start_time) if now > start_time else 0
                                self.server_app.notify_ws({
                                    "type": "transfer_progress",
                                    "transfer_type": "upload",
                                    "peer_ip": peer_ip,
                                    "packet_id": req_packet_id,
                                    "file_id": req_file_id,
                                    "bytes_sent": bytes_sent,
                                    "progress": progress,
                                    "speed": speed,
                                    "status": "uploading"
                                })
                                last_progress_time = now
                                
                        f.close()
                        print(f"[TCP-SERVE] Upload COMPLETE. Sent {bytes_sent} bytes.", flush=True)
                        self.server_app.notify_ws({
                            "type": "transfer_progress",
                            "transfer_type": "upload",
                            "peer_ip": peer_ip,
                            "packet_id": req_packet_id,
                            "file_id": req_file_id,
                            "progress": 100,
                            "status": "completed"
                        })
                    else:
                        print(f"[TCP-SERVE] FILE NOT FOUND for packet={req_packet_id} file={req_file_id}", flush=True)
                else:
                    print(f"[TCP-SERVE] file_info has < 2 parts: {file_info}", flush=True)
            else:
                print(f"[TCP-SERVE] Unexpected command base {command_base}, not GETFILEDATA", flush=True)
            stream.close()
        except Exception as e:
            import traceback
            print(f"[TCP-SERVE] ERROR for {peer_ip}: {e}", flush=True)
            traceback.print_exc()
            try:
                stream.close()
            except Exception:
                pass

# TCP Client task for Downloads
async def download_file_task(server_app, peer_ip, peer_port, packet_id, file_id, filename, file_size):
    print(f"[TCP-DL] Starting download: peer={peer_ip}:{peer_port} packet_id={packet_id} file_id={file_id} name={filename} size={file_size}", flush=True)
    try:
        # Create TCP connection
        stream = await TCPClient().connect(peer_ip, peer_port)
        print(f"[TCP-DL] TCP connected to {peer_ip}:{peer_port}", flush=True)
        
        # Standard IPMSG hex conversion
        try:
            packet_id_hex = format(int(packet_id), 'x')
        except ValueError:
            packet_id_hex = packet_id
            
        try:
            file_id_hex = format(int(file_id), 'x')
        except ValueError:
            file_id_hex = file_id
            
        # Prepare request packet per IP Messenger spec:
        # Ver:PacketNo:SenderName:SenderHost:IPMSG_GETFILEDATA:packet_id_hex:file_id_hex:offset_hex:
        username = server_app.config.get("username", "User")
        hostname = server_app.config.get("hostname", "Host")
        req_id = int(time.time() * 1000) % 2147483647
        req_cmd = IPMSG_GETFILEDATA | IPMSG_UTF8OPT
        req_str = f"1:{req_id}:{username}:{hostname}:{req_cmd}:{packet_id_hex}:{file_id_hex}:0:"
        req_bytes = req_str.encode("utf-8") + b"\x00"
        
        print(f"[TCP-DL] Sending request: '{req_str}' + NULL byte", flush=True)
        print(f"[TCP-DL] Request bytes repr: {repr(req_bytes)}", flush=True)
        await stream.write(req_bytes)
        
        # Target local file
        local_path = os.path.join(server_app.downloads_dir, filename)
        base, ext = os.path.splitext(filename)
        counter = 1
        while os.path.exists(local_path):
            local_path = os.path.join(server_app.downloads_dir, f"{base}_{counter}{ext}")
            counter += 1
        
        print(f"[TCP-DL] Saving to: {local_path}", flush=True)
            
        f = open(local_path, "wb")
        bytes_received = 0
        start_time = time.time()
        last_progress_time = start_time
        
        while bytes_received < file_size:
            try:
                chunk = await stream.read_bytes(min(65536, file_size - bytes_received), partial=True)
            except tornado.iostream.StreamClosedError:
                print(f"[TCP-DL] Stream closed by peer after {bytes_received} bytes", flush=True)
                break
            if not chunk:
                print(f"[TCP-DL] Empty chunk received after {bytes_received} bytes", flush=True)
                break
            f.write(chunk)
            bytes_received += len(chunk)
            
            now = time.time()
            if now - last_progress_time > 0.4 or bytes_received >= file_size:
                progress = int((bytes_received / file_size) * 100) if file_size > 0 else 100
                speed = bytes_received / (now - start_time) if now > start_time else 0
                server_app.notify_ws({
                    "type": "transfer_progress",
                    "transfer_type": "download",
                    "peer_ip": peer_ip,
                    "packet_id": packet_id,
                    "file_id": file_id,
                    "bytes_received": bytes_received,
                    "progress": progress,
                    "speed": speed,
                    "status": "downloading"
                })
                last_progress_time = now
                
        f.close()
        try:
            stream.close()
        except Exception:
            pass
        
        print(f"[TCP-DL] Download finished. Received {bytes_received}/{file_size} bytes.", flush=True)
        
        if bytes_received >= file_size:
            server_app.notify_ws({
                "type": "transfer_progress",
                "transfer_type": "download",
                "peer_ip": peer_ip,
                "packet_id": packet_id,
                "file_id": file_id,
                "progress": 100,
                "status": "completed",
                "local_path": local_path,
                "filename": filename
            })
            
            # Update history message download status
            for msg in server_app.history:
                if msg.get("peer_ip") == peer_ip and (str(msg.get("packet_id", "")) == str(packet_id) or str(msg.get("id", "")) == str(packet_id)):
                    for f_info in msg.get("files", []):
                        if str(f_info.get("id")) == str(file_id):
                            f_info["status"] = "completed"
                            f_info["local_path"] = local_path
            server_app.save_history()
        else:
            print(f"[TCP-DL] INCOMPLETE: got {bytes_received}/{file_size} bytes", flush=True)
            server_app.notify_ws({
                "type": "transfer_progress",
                "transfer_type": "download",
                "peer_ip": peer_ip,
                "packet_id": packet_id,
                "file_id": file_id,
                "status": "failed",
                "error": f"Incomplete: {bytes_received}/{file_size} bytes"
            })
    except Exception as e:
        import traceback
        print(f"[TCP-DL] EXCEPTION: {e}", flush=True)
        traceback.print_exc()
        server_app.notify_ws({
            "type": "transfer_progress",
            "transfer_type": "download",
            "peer_ip": peer_ip,
            "packet_id": packet_id,
            "file_id": file_id,
            "status": "failed",
            "error": str(e)
        })

# Combined Static File Handler to serve from both downloads and shared folders
class CombinedFileHandler(tornado.web.StaticFileHandler):
    def initialize(self, downloads_path, shared_path, **kwargs):
        self.downloads_path = downloads_path
        self.shared_path = shared_path
        super().initialize(path=downloads_path, **kwargs)

    async def get(self, path, include_body=True):
        if os.path.exists(os.path.join(self.downloads_path, path)):
            self.root = self.downloads_path
        else:
            self.root = self.shared_path
        await super().get(path, include_body)

# File Upload HTTP Handler (Frontend to Server Shared folder)
class FileUploadHandler(tornado.web.RequestHandler):
    def initialize(self, server):
        self.server = server
        
    def post(self):
        if not self.request.files.get("file"):
            self.write(json.dumps({"success": False, "error": "No file in request"}))
            return
            
        file_obj = self.request.files["file"][0]
        filename = file_obj["filename"]
        body = file_obj["body"]
        
        filepath = os.path.join(self.server.shared_dir, filename)
        with open(filepath, "wb") as f:
            f.write(body)
            
        self.write(json.dumps({
            "success": True,
            "filename": filename,
            "size": len(body),
            "mtime": int(time.time()),
            "path": filepath
        }))

# WebSocket Handler for communication between local browser client and Python process
class ChatWebSocketHandler(tornado.websocket.WebSocketHandler):
    def initialize(self, server):
        self.server = server

    def check_origin(self, origin):
        return True

    def open(self):
        self.server.ws_clients.add(self)
        print("Browser UI client connected to backend WebSocket.")
        # Send initial status, peers, and history
        self.write_message(json.dumps({
            "type": "init",
            "config": self.server.config,
            "peers": list(self.server.peers.values()),
            "history": self.server.history
        }))

    def on_close(self):
        self.server.ws_clients.remove(self)
        print("Browser UI client disconnected.")

    async def on_message(self, message):
        try:
            data = json.loads(message)
            msg_type = data.get("type")
            
            if msg_type == "send_message":
                peer_ip = data.get("peer_ip")
                peer_port = int(data.get("peer_port", 2425))
                text = data.get("text", "")
                files = data.get("files", [])
                
                packet_id = int(time.time() * 1000) % 2147483647
                
                print(f"[WS-SEND] send_message to {peer_ip}:{peer_port} text='{text[:50]}' files={len(files)} packet_id={packet_id}", flush=True)
                
                # Check for attachments
                udp_cmd = IPMSG_SENDMSG | IPMSG_UTF8OPT
                add_data = text
                
                saved_files_meta = []
                if files:
                    udp_cmd |= IPMSG_FILEATTACHOPT
                    attachment_strings = []
                    
                    for index, f_info in enumerate(files):
                        # Register in server share cache
                        fid = str(index)
                        fname = f_info["filename"]
                        fsize = f_info["size"]
                        fmtime = f_info["mtime"]
                        fpath = f_info["path"]
                        
                        print(f"[WS-SEND] Registering file: id={fid} name={fname} size={fsize} path={fpath}", flush=True)
                        
                        self.server.register_shared_file(str(packet_id), fid, fname, fpath, fsize)
                        
                        # Standard IP Messenger: size and mtime in hex, fileattr in hex
                        size_hex = format(fsize, 'x')
                        mtime_hex = format(fmtime, 'x')
                        ftype_hex = format(IPMSG_FILE_REGULAR, 'x')
                        
                        # Format: fileID:filename:size_hex:mtime_hex:fileattr_hex:
                        attachment_str = f"{fid}:{fname}:{size_hex}:{mtime_hex}:{ftype_hex}:"
                        attachment_strings.append(attachment_str)
                        print(f"[WS-SEND] Attachment string: '{attachment_str}'", flush=True)
                        
                        saved_files_meta.append({
                            "id": fid,
                            "name": fname,
                            "size": fsize,
                            "mtime": fmtime,
                            "type": IPMSG_FILE_REGULAR,
                            "status": "pending",
                            "progress": 0
                        })
                        
                    attachments_payload = "\x07".join(attachment_strings) + "\x07"
                    add_data = f"{text}\x00{attachments_payload}"
                    
                # Send packet over UDP via the UDP manager
                print(f"[WS-SEND] UDP cmd={udp_cmd} (hex={hex(udp_cmd)})", flush=True)
                print(f"[WS-SEND] Full additional_data repr: {repr(add_data[:200])}", flush=True)
                self.server.udp_manager.send_udp(peer_ip, peer_port, udp_cmd, add_data, packet_id=packet_id)
                
                # Save to history
                msg = self.server.add_message_to_history(
                    peer_ip, peer_port, self.server.config["username"], self.server.config["hostname"],
                    "sent", text, saved_files_meta
                )
                
                # Assign the original packet ID to sync delivery receipts
                msg["packet_id"] = str(packet_id)
                self.server.save_history()
                
                print(f"[WS-SEND] Message sent successfully. History msg id={msg['id']}", flush=True)
                
                # Notify UI
                self.write_message(json.dumps({
                    "type": "new_message",
                    "message": msg
                }))
                
            elif msg_type == "download_file":
                peer_ip = data.get("peer_ip")
                peer_port = int(data.get("peer_port", 2425))
                packet_id = data.get("packet_id")
                file_id = data.get("file_id")
                filename = data.get("filename")
                file_size = int(data.get("file_size"))
                
                print(f"[WS-DL] download_file request: peer={peer_ip}:{peer_port} packet_id={packet_id} file_id={file_id} name={filename} size={file_size}", flush=True)
                
                # Fire and forget download coroutine
                tornado.ioloop.IOLoop.current().spawn_callback(
                    download_file_task, self.server, peer_ip, peer_port, packet_id, file_id, filename, file_size
                )
                
            elif msg_type == "update_settings":
                new_cfg = data.get("config", {})
                
                # Check status changes (absence notification broadcast)
                status_changed = new_cfg.get("status") != self.server.config.get("status")
                name_changed = new_cfg.get("username") != self.server.config.get("username")
                
                self.server.config.update(new_cfg)
                self.server.save_config()
                
                # Broadcast entry or absence packet to show active change
                if status_changed or name_changed:
                    cmd = IPMSG_BR_ENTRY
                    if self.server.config.get("status") == "away":
                        cmd |= IPMSG_BR_ABSENCE
                        payload = self.server.config.get("absence_msg", "Away")
                    else:
                        payload = self.server.config.get("username", "User")
                        
                    # Re-scan/announce
                    self.server.udp_manager.broadcast_scan()
                    
                self.write_message(json.dumps({
                    "type": "settings_updated",
                    "config": self.server.config
                }))
                
            elif msg_type == "scan_network":
                self.server.udp_manager.broadcast_scan()
                self.write_message(json.dumps({
                    "type": "scan_started"
                }))
                
            elif msg_type == "clear_chat":
                peer_ip = data.get("peer_ip")
                # Remove from history
                self.server.history = [m for m in self.server.history if m.get("peer_ip") != peer_ip]
                self.server.save_history()
                self.write_message(json.dumps({
                    "type": "chat_cleared",
                    "peer_ip": peer_ip
                }))
                
        except Exception as e:
            print("WebSocket on_message error:", e)

class MainRedirectHandler(tornado.web.RequestHandler):
    def get(self):
        self.redirect("/index.html")

# Periodic Peer cleanup (removes inactive peers)
def clean_peers_job(server_app):
    now = time.time()
    dead_keys = []
    # If a peer hasn't replied to broadcasts in 45 seconds, remove them
    for key, peer in server_app.peers.items():
        if now - peer["last_seen"] > 45:
            dead_keys.append(key)
            
    if dead_keys:
        for k in dead_keys:
            del server_app.peers[k]
        server_app.notify_ws({
            "type": "peers_updated",
            "peers": list(server_app.peers.values())
        })

# Periodic broadcast to keep user visible
def keep_alive_broadcast_job(udp_manager):
    udp_manager.broadcast_scan()

def main():
    parser = argparse.ArgumentParser(description="IP Messenger server/client backend")
    parser.add_argument("--port", type=int, default=2425, help="Port to bind UDP/TCP sockets (default: 2425)")
    args = parser.parse_args()
    
    server_app = ServerApp(port=args.port)
    
    # Initialize UDP socket manager
    udp_manager = UDPManager(server_app)
    server_app.udp_manager = udp_manager
    
    # Start TCP Server for File Sharing (Uploads)
    try:
        tcp_server = FileShareTCPServer(server_app)
        tcp_server.listen(args.port)
        print(f"Bound TCP server to port {args.port} for file transfers")
    except Exception as e:
        print(f"Failed to start TCP file transfer server on port {args.port} (Port may be in use): {e}")
        
    # HTTP and WebSocket Routing
    app = tornado.web.Application([
        (r"/", MainRedirectHandler),
        (r"/ws", ChatWebSocketHandler, dict(server=server_app)),
        (r"/upload_shared", FileUploadHandler, dict(server=server_app)),
        (r"/downloads/(.*)", CombinedFileHandler, {"downloads_path": server_app.downloads_dir, "shared_path": server_app.shared_dir}),
        (r"/(.*)", tornado.web.StaticFileHandler, {"path": os.path.join(server_app.base_dir, "frontend"), "default_filename": "index.html"}),
    ])
    
    # Server listens on port 2425 for web assets as well!
    # Wait, if standard IP Messenger is running, binding TCP to port 2425 might fail.
    # What port should our web app host on? Let's check!
    # If TCP bind for files succeeded on port 2425, Tornado HTTP server can run on port 2425.
    # If binding fails, we can bind to port 2425, and if that is in use, we can try another port for HTTP.
    # However, to be simple, we can run the HTTP server on port 2425.
    # What if 2425 is in use by another IP Messenger instance? The user should close it, or we try port 2425.
    try:
        app.listen(args.port)
        print(f"Stunning Web Interface hosted at http://localhost:{args.port}/")
    except Exception as e:
        # If port 2425 is occupied, try hosting HTTP server on port 8080 or port 2426
        alternative_http_port = 8080 if args.port == 2425 else args.port + 1000
        try:
            app.listen(alternative_http_port)
            print(f"Stunning Web Interface hosted at http://localhost:{alternative_http_port}/ (Port {args.port} HTTP bound failed, running fallback)")
        except Exception as err:
            print(f"Failed to bind HTTP server to fallback port {alternative_http_port}: {err}")
            sys.exit(1)
            
    # Setup periodic routines
    # Broadcast entry scan on startup
    tornado.ioloop.IOLoop.current().call_later(1.0, udp_manager.broadcast_scan)
    
    # Periodic scan every 20 seconds
    tornado.ioloop.PeriodicCallback(
        lambda: keep_alive_broadcast_job(udp_manager), 20000
    ).start()
    
    # Periodic peer cleanup every 10 seconds
    tornado.ioloop.PeriodicCallback(
        lambda: clean_peers_job(server_app), 10000
    ).start()
    
    # Handle shutdown cleanup
    def shutdown_cleanup():
        print("Shutting down... Broadcasting exit packet.")
        # Broadcast EXIT packet
        udp_manager.send_udp("255.255.255.255", args.port, IPMSG_BR_EXIT, server_app.config.get("username", "User"))
        # Also broadcast to custom IPs
        for ip in server_app.config.get("broadcast_ips", []):
            if ip != "255.255.255.255":
                udp_manager.send_udp(ip, args.port, IPMSG_BR_EXIT, server_app.config.get("username", "User"))
                
    import atexit
    atexit.register(shutdown_cleanup)
    
    try:
        tornado.ioloop.IOLoop.current().start()
    except KeyboardInterrupt:
        print("\nStopping server.")

if __name__ == "__main__":
    main()
