// Global Application State
let ws = null;
let myConfig = {};
let peers = {};
let chatHistory = [];
let activePeerKey = null;
let pendingAttachments = [];
let manualIps = [];
let uploadTransfers = {};
let downloadTransfers = {};
let activeSidebarTab = 'chats';

const serverBaseUrl = window.location.protocol === 'file:' ? 'http://localhost:2425' : '';

// Web Audio API Synthesizer
const soundEffects = {
    audioCtx: null,
    init() {
        if (!this.audioCtx) {
            this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
    },
    play(type) {
        try {
            this.init();
            if (this.audioCtx.state === 'suspended') this.audioCtx.resume();
            const osc = this.audioCtx.createOscillator();
            const gain = this.audioCtx.createGain();
            osc.connect(gain);
            gain.connect(this.audioCtx.destination);
            const now = this.audioCtx.currentTime;
            if (type === 'send') {
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(650, now);
                osc.frequency.exponentialRampToValueAtTime(950, now + 0.12);
                gain.gain.setValueAtTime(0.08, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
                osc.start(now); osc.stop(now + 0.13);
            } else if (type === 'receive') {
                osc.type = 'sine';
                osc.frequency.setValueAtTime(900, now);
                osc.frequency.setValueAtTime(1150, now + 0.06);
                gain.gain.setValueAtTime(0.12, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
                osc.start(now); osc.stop(now + 0.2);
            } else if (type === 'online') {
                osc.type = 'sine';
                osc.frequency.setValueAtTime(523.25, now);
                osc.frequency.setValueAtTime(659.25, now + 0.05);
                osc.frequency.setValueAtTime(783.99, now + 0.1);
                osc.frequency.setValueAtTime(1046.50, now + 0.15);
                gain.gain.setValueAtTime(0.06, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
                osc.start(now); osc.stop(now + 0.4);
            }
        } catch (e) { console.warn("Audio synthesis block:", e); }
    }
};

// UI Elements
const els = {
    peersUl: document.getElementById('peers-ul'),
    activePeerCount: document.getElementById('active-peer-count'),
    chatsUl: document.getElementById('chats-ul'),
    chatsCount: document.getElementById('chats-count'),
    tabChats: document.getElementById('tab-chats'),
    tabActive: document.getElementById('tab-active'),
    chatsContainer: document.getElementById('chats-container'),
    activeContainer: document.getElementById('active-container'),
    chatsTabBadge: document.getElementById('chats-tab-badge'),
    activeTabBadge: document.getElementById('active-tab-badge'),
    chatWelcome: document.getElementById('chat-welcome'),
    chatActive: document.getElementById('chat-active'),
    chatPeerName: document.getElementById('chat-peer-name'),
    chatPeerDetails: document.getElementById('chat-peer-details'),
    chatPeerStatusDot: document.getElementById('chat-peer-status-dot'),
    chatPeerAvatar: document.getElementById('chat-peer-avatar'),
    messagesListUl: document.getElementById('messages-list-ul'),
    chatMessagesBox: document.getElementById('chat-messages-box'),
    chatInput: document.getElementById('chat-input'),
    btnSend: document.getElementById('btn-send'),
    btnScan: document.getElementById('btn-scan'),
    btnToggleSettings: document.getElementById('btn-toggle-settings'),
    btnSaveSettings: document.getElementById('btn-save-settings'),
    btnAttach: document.getElementById('btn-attach'),
    btnHeaderAttach: document.getElementById('btn-header-attach'),
    fileInput: document.getElementById('file-input'),
    btnClearChat: document.getElementById('btn-clear-chat'),
    btnCancelAttachments: document.getElementById('btn-cancel-attachments'),
    attachmentPreview: document.getElementById('attachment-preview'),
    previewFilesList: document.getElementById('preview-files-list'),
    dropOverlay: document.getElementById('drop-overlay'),
    dropPeerName: document.getElementById('drop-peer-name'),
    rightPanel: document.getElementById('right-panel'),
    rightPanelTitle: document.getElementById('right-panel-title'),
    btnCloseRight: document.getElementById('btn-close-right'),
    settingsUsername: document.getElementById('settings-username'),
    settingsAbsence: document.getElementById('settings-absence'),
    settingsToggleBroadcast: document.getElementById('settings-toggle-broadcast'),
    settingsIsMaster: document.getElementById('settings-is-master'),
    settingsMasterIp: document.getElementById('settings-master-ip'),
    inputManualIp: document.getElementById('input-manual-ip'),
    btnAddIp: document.getElementById('btn-add-ip'),
    manualIpsList: document.getElementById('manual-ips-list'),
    transfersList: document.getElementById('transfers-list'),
    emptyTransfers: document.getElementById('empty-transfers'),
    btnClearTransfers: document.getElementById('btn-clear-transfers'),
    myDisplayName: document.getElementById('my-display-name'),
    myDisplayHost: document.getElementById('my-display-host'),
    myAvatar: document.getElementById('my-avatar'),
    myStatusDot: document.getElementById('my-status-dot'),
    quickStatus: document.getElementById('quick-status'),
    peerSearch: document.getElementById('peer-search'),
    // Mobile & new elements
    sidebar: document.getElementById('sidebar'),
    sidebarBackdrop: document.getElementById('sidebar-backdrop'),
    connectionBar: document.getElementById('connection-bar'),
    btnMobileSidebar: document.getElementById('btn-mobile-sidebar'),
    btnMobileSidebarWelcome: document.getElementById('btn-mobile-sidebar-welcome'),
    btnBackMobile: document.getElementById('btn-back-mobile')
};

// Start Up Init
window.addEventListener('DOMContentLoaded', () => {
    initTheme();
    connectWebSocket();
    setupEventBindings();
    setupMobileHandlers();
    setupKeyboardShortcuts();
    if (typeof lucide !== 'undefined') lucide.createIcons();
});

// Mobile sidebar handlers
function setupMobileHandlers() {
    if (els.btnMobileSidebar) {
        els.btnMobileSidebar.onclick = openMobileSidebar;
    }
    if (els.btnMobileSidebarWelcome) {
        els.btnMobileSidebarWelcome.onclick = openMobileSidebar;
    }
    if (els.sidebarBackdrop) {
        els.sidebarBackdrop.onclick = closeMobileSidebar;
    }
    if (els.btnBackMobile) {
        els.btnBackMobile.onclick = () => {
            closeMobileSidebar();
            if (window.innerWidth <= 768) {
                openMobileSidebar();
            }
        };
    }
}

function openMobileSidebar() {
    if (els.sidebar) els.sidebar.classList.add('open');
    if (els.sidebarBackdrop) els.sidebarBackdrop.classList.add('active');
    document.body.style.overflow = 'hidden';
}

function closeMobileSidebar() {
    if (els.sidebar) els.sidebar.classList.remove('open');
    if (els.sidebarBackdrop) els.sidebarBackdrop.classList.remove('active');
    document.body.style.overflow = '';
}

// Keyboard shortcuts
function setupKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (els.rightPanel.classList.contains('open') || !els.rightPanel.classList.contains('collapsed')) {
                els.rightPanel.classList.add('collapsed');
                els.rightPanel.classList.remove('open');
            } else {
                closeMobileSidebar();
            }
        }
    });
}

// Connect to Python Backend WS
function connectWebSocket() {
    let wsUrl;
    if (window.location.protocol === 'file:') {
        wsUrl = 'ws://localhost:2425/ws';
    } else {
        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        wsUrl = `${wsProto}//${window.location.host}/ws`;
    }
    
    ws = new WebSocket(wsUrl);
    
    ws.onopen = () => {
        console.log("WebSocket linked to backend server");
        updateConnectionBar('connected');
    };
    
    ws.onclose = () => {
        console.warn("WebSocket disconnected, retrying connection in 3s...");
        updateConnectionBar('reconnecting');
        setTimeout(connectWebSocket, 3000);
    };
    
    ws.onerror = (err) => {
        console.error("WS error:", err);
        updateConnectionBar('reconnecting');
    };
    
    ws.onmessage = (event) => {
        const data = JSON.parse(event.data);
        handleServerEvent(data);
    };
}

// Connection status bar
function updateConnectionBar(status) {
    if (!els.connectionBar) return;
    els.connectionBar.className = 'connection-bar ' + status;
    if (status === 'connected') {
        setTimeout(() => {
            els.connectionBar.classList.add('fade-out');
        }, 2000);
    }
}

// Handle socket packets from backend
function handleServerEvent(data) {
    switch (data.type) {
        case 'init':
            myConfig = data.config;
            chatHistory = data.history;
            peers = {};
            data.peers.forEach(p => {
                const k = `${p.ip}:${p.port}`;
                peers[k] = p;
            });
            manualIps = (myConfig.broadcast_ips || []).filter(ip => ip !== '255.255.255.255');
            renderPeers();
            renderSettings();
            updateMyCard();
            break;
            
        case 'peers_updated':
            const oldPeerCount = Object.keys(peers).length;
            const newPeersMap = {};
            data.peers.forEach(p => {
                const k = `${p.ip}:${p.port}`;
                newPeersMap[k] = p;
            });
            const newPeerKeys = Object.keys(newPeersMap);
            const oldPeerKeys = Object.keys(peers);
            const freshKeys = newPeerKeys.filter(x => !oldPeerKeys.includes(x));
            peers = newPeersMap;
            renderPeers();
            if (freshKeys.length > 0 && oldPeerCount > 0) soundEffects.play('online');
            if (activePeerKey && !peers[activePeerKey]) selectPeer(activePeerKey);
            break;
            
        case 'new_message':
            const msg = data.message;
            chatHistory.push(msg);
            const isFromActive = activePeerKey && msg.peer_ip === activePeerKey.split(':')[0];
            if (isFromActive) {
                appendMessage(msg);
                scrollToBottom();
                if (msg.direction === 'received') soundEffects.play('receive');
            } else {
                if (msg.direction === 'received') {
                    soundEffects.play('receive');
                    const key = `${msg.peer_ip}:${msg.peer_port}`;
                    if (peers[key]) {
                        peers[key].unread = (peers[key].unread || 0) + 1;
                        renderPeers();
                    }
                }
            }
            // Re-render peer list to update last message preview
            renderPeers();
            break;
            
        case 'message_delivered':
            const deliveredPeerIp = data.peer_ip;
            const ackPacketId = data.packet_id;
            chatHistory.forEach(m => {
                if (m.peer_ip === deliveredPeerIp && m.packet_id === ackPacketId) {
                    m.delivered = true;
                    const tickEl = document.querySelector(`[data-msg-packet-id="${ackPacketId}"] .check-tick`);
                    if (tickEl) {
                        tickEl.innerHTML = '<i data-lucide="check-check" class="message-status-icon read"></i>';
                        lucide.createIcons();
                    }
                }
            });
            break;
            
        case 'transfer_progress':
            updateTransferProgress(data);
            break;
            
        case 'settings_updated':
            myConfig = data.config;
            updateMyCard();
            showToast("Settings updated successfully!", "check-circle");
            break;
            
        case 'scan_started':
            showToast("Scanning subnet...", "radar");
            const scanIcon = els.btnScan.querySelector('svg, i');
            if (scanIcon) {
                scanIcon.classList.add('spin');
                setTimeout(() => scanIcon.classList.remove('spin'), 1500);
            }
            break;
            
        case 'chat_cleared':
            chatHistory = chatHistory.filter(m => m.peer_ip !== data.peer_ip);
            if (activePeerKey && activePeerKey.split(':')[0] === data.peer_ip) {
                els.messagesListUl.innerHTML = '';
            }
            showToast("Chat cleared.", "trash-2");
            break;
    }
}

// Settings rendering
function renderSettings() {
    els.settingsUsername.value = myConfig.username || '';
    els.settingsAbsence.value = myConfig.absence_msg || 'Away from desk';
    els.settingsToggleBroadcast.checked = myConfig.broadcast_ips.includes('255.255.255.255');
    els.settingsIsMaster.checked = myConfig.is_member_master || false;
    els.settingsMasterIp.value = myConfig.member_master_ip || '';
    if (myConfig.is_member_master) {
        document.getElementById('master-ip-field-wrapper').classList.add('hidden');
    } else {
        document.getElementById('master-ip-field-wrapper').classList.remove('hidden');
    }
    renderManualIps();
}

function renderManualIps() {
    els.manualIpsList.innerHTML = '';
    manualIps.forEach((ip, idx) => {
        const li = document.createElement('li');
        li.className = 'manual-ip-item';
        li.innerHTML = `<span>${ip}</span><button class="btn-remove-ip" data-idx="${idx}"><i data-lucide="trash-2"></i></button>`;
        els.manualIpsList.appendChild(li);
    });
    document.querySelectorAll('.btn-remove-ip').forEach(btn => {
        btn.onclick = (e) => {
            const idx = parseInt(e.currentTarget.getAttribute('data-idx'));
            manualIps.splice(idx, 1);
            renderManualIps();
        };
    });
    lucide.createIcons();
}

function updateMyCard() {
    els.myDisplayName.innerText = myConfig.username;
    els.myDisplayHost.innerText = `${myConfig.hostname} (port ${myConfig.port})`;
    els.myAvatar.innerText = myConfig.username.charAt(0).toUpperCase();
    els.myAvatar.style.background = getAvatarGradient(myConfig.username);
    els.quickStatus.value = myConfig.status;
    els.myStatusDot.className = `status-dot ${myConfig.status}`;
}

// Helper: Get last message text for a peer
function getLastMessageForPeer(peerIp) {
    for (let i = chatHistory.length - 1; i >= 0; i--) {
        const m = chatHistory[i];
        if (m.peer_ip === peerIp) {
            if (m.files && m.files.length > 0 && (!m.text || m.text.trim() === '')) {
                return `📎 ${m.files.length} file(s)`;
            }
            if (m.text && m.text.trim()) {
                const prefix = m.direction === 'sent' ? 'You: ' : '';
                return prefix + m.text.substring(0, 40) + (m.text.length > 40 ? '...' : '');
            }
            return '';
        }
    }
    return '';
}

// Get last message time for a peer
function getLastMessageTime(peerIp) {
    for (let i = chatHistory.length - 1; i >= 0; i--) {
        const m = chatHistory[i];
        if (m.peer_ip === peerIp) {
            const d = new Date(m.timestamp * 1000);
            const now = new Date();
            if (d.toDateString() === now.toDateString()) {
                return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
            } else {
                return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
            }
        }
    }
    return '';
}

// Sidebar Peer Rendering
function renderPeers() {
    const searchQuery = els.peerSearch.value.toLowerCase();
    const recentSeen = new Set();
    const recentList = [];
    
    for (let i = chatHistory.length - 1; i >= 0; i--) {
        const m = chatHistory[i];
        const key = `${m.peer_ip}:${m.peer_port}`;
        if (!recentSeen.has(key)) {
            recentSeen.add(key);
            const isOnline = !!peers[key];
            const peerObj = isOnline ? peers[key] : {
                ip: m.peer_ip, port: m.peer_port,
                username: m.username || m.peer_username || m.peer_ip,
                hostname: m.hostname || m.peer_hostname || 'offline',
                status: 'offline', unread: 0
            };
            recentList.push(peerObj);
        }
    }
    
    const filteredActive = Object.values(peers).filter(p =>
        p.username.toLowerCase().includes(searchQuery) || p.ip.includes(searchQuery)
    );
    const filteredRecent = recentList.filter(p =>
        p.username.toLowerCase().includes(searchQuery) || p.ip.includes(searchQuery)
    );
    
    // Render Active Now
    els.peersUl.innerHTML = '';
    els.activePeerCount.innerText = filteredActive.length;
    if (filteredActive.length === 0) {
        els.peersUl.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon"><i data-lucide="wifi-off"></i></div>
                <p class="empty-state-title">No matching peers online</p>
            </div>`;
    } else {
        filteredActive.sort((a, b) => b.last_seen - a.last_seen);
        filteredActive.forEach(p => {
            const key = `${p.ip}:${p.port}`;
            const isActive = key === activePeerKey;
            const unreadCount = p.unread || 0;
            const li = document.createElement('li');
            li.className = `peer-item ${isActive ? 'active' : ''}`;
            li.onclick = () => { selectPeer(key); closeMobileSidebar(); };
            const subtitle = p.status === 'away' ? `Absence: ${p.absence_msg}` : p.ip;
            const statusClass = p.status || 'online';
            const lastMsg = getLastMessageForPeer(p.ip);
            const lastTime = getLastMessageTime(p.ip);
            li.innerHTML = `
                <div class="peer-item-avatar">
                    <div class="item-avatar" style="background: ${getAvatarGradient(p.username)}">${p.username.charAt(0).toUpperCase()}</div>
                    <span class="status-dot ${statusClass}"></span>
                </div>
                <div class="peer-item-details">
                    <div class="peer-item-name">${p.username}</div>
                    <div class="last-msg-preview" title="${lastMsg || subtitle}">${lastMsg || subtitle}</div>
                </div>
                <div class="peer-item-meta">
                    <span class="peer-item-time">${lastTime || p.hostname}</span>
                    ${unreadCount > 0 ? `<span class="unread-badge">${unreadCount}</span>` : ''}
                </div>
            `;
            els.peersUl.appendChild(li);
        });
    }
    
    // Render Recent Chats
    els.chatsUl.innerHTML = '';
    els.chatsCount.innerText = filteredRecent.length;
    if (filteredRecent.length === 0) {
        els.chatsUl.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon"><i data-lucide="message-square"></i></div>
                <p class="empty-state-title">No recent chats</p>
            </div>`;
    } else {
        filteredRecent.forEach(p => {
            const key = `${p.ip}:${p.port}`;
            const isActive = key === activePeerKey;
            const unreadCount = p.unread || 0;
            const li = document.createElement('li');
            li.className = `peer-item ${isActive ? 'active' : ''} ${p.status === 'offline' ? 'offline' : ''}`;
            li.onclick = () => { selectPeer(key); closeMobileSidebar(); };
            const statusClass = p.status || 'online';
            const lastMsg = getLastMessageForPeer(p.ip);
            const lastTime = getLastMessageTime(p.ip);
            const lastMsgPreview = lastMsg || (p.status === 'offline' ? 'Offline' : p.ip);
            li.innerHTML = `
                <div class="peer-item-avatar">
                    <div class="item-avatar" style="background: ${getAvatarGradient(p.username)}">${p.username.charAt(0).toUpperCase()}</div>
                    <span class="status-dot ${statusClass}"></span>
                </div>
                <div class="peer-item-details">
                    <div class="peer-item-name">${p.username}</div>
                    <div class="last-msg-preview" title="${lastMsgPreview}">${lastMsgPreview}</div>
                </div>
                <div class="peer-item-meta">
                    <span class="peer-item-time">${lastTime || p.hostname}</span>
                    ${unreadCount > 0 ? `<span class="unread-badge">${unreadCount}</span>` : ''}
                </div>
            `;
            els.chatsUl.appendChild(li);
        });
    }
    
    // Tab badges
    const totalUnread = Object.values(peers).reduce((sum, p) => sum + (p.unread || 0), 0);
    if (els.chatsTabBadge) {
        if (totalUnread > 0) { els.chatsTabBadge.innerText = totalUnread; els.chatsTabBadge.style.display = 'flex'; }
        else { els.chatsTabBadge.style.display = 'none'; }
    }
    const onlinePeersCount = Object.keys(peers).length;
    if (els.activeTabBadge) {
        if (onlinePeersCount > 0) { els.activeTabBadge.innerText = onlinePeersCount; els.activeTabBadge.style.display = 'flex'; }
        else { els.activeTabBadge.style.display = 'none'; }
    }
    lucide.createIcons();
}

// Chat Peer Selection
function selectPeer(key) {
    activePeerKey = key;
    renderPeers();
    if (!key) {
        els.chatWelcome.classList.remove('hidden');
        els.chatActive.classList.add('hidden');
        return;
    }
    els.chatWelcome.classList.add('hidden');
    els.chatActive.classList.remove('hidden');
    
    let peer = peers[key];
    if (!peer) {
        const parts = key.split(':');
        const ip = parts[0];
        const port = parseInt(parts[1]);
        const m = chatHistory.find(msg => msg.peer_ip === ip && msg.peer_port === port);
        if (m) {
            peer = { ip, port, username: m.username || m.peer_username || ip, hostname: m.hostname || m.peer_hostname || 'offline', status: 'offline', unread: 0 };
        } else {
            peer = { ip, port, username: ip, hostname: 'offline', status: 'offline', unread: 0 };
        }
    }
    
    els.chatPeerName.innerText = peer.username;
    els.chatPeerDetails.innerText = `${peer.ip}:${peer.port} • ${peer.hostname}`;
    els.chatPeerAvatar.innerText = peer.username.charAt(0).toUpperCase();
    els.chatPeerAvatar.style.background = getAvatarGradient(peer.username);
    els.chatPeerStatusDot.className = `status-dot ${peer.status || 'online'}`;
    
    if (peer.status === 'offline') {
        els.chatInput.disabled = true;
        els.chatInput.placeholder = "Peer is offline. You cannot send messages.";
        els.btnSend.disabled = true;
        els.btnAttach.disabled = true;
        els.btnHeaderAttach.disabled = true;
    } else {
        els.chatInput.disabled = false;
        els.chatInput.placeholder = "Type a message...";
        els.btnSend.disabled = false;
        els.btnAttach.disabled = false;
        els.btnHeaderAttach.disabled = false;
    }
    
    if (peer.unread) { peer.unread = 0; renderPeers(); }
    els.dropPeerName.innerText = peer.username;
    pendingAttachments = [];
    hideAttachmentPreview();
    renderMessages();
    
    // Focus input on desktop
    if (window.innerWidth > 768) {
        setTimeout(() => els.chatInput.focus(), 100);
    }
}

// Render Messages
function renderMessages() {
    els.messagesListUl.innerHTML = '';
    if (!activePeerKey) return;
    const peerIp = activePeerKey.split(':')[0];
    const filtered = chatHistory.filter(m => m.peer_ip === peerIp);
    let lastDateStr = '';
    let lastDirection = null;
    let lastTimestamp = 0;
    
    filtered.forEach((m, idx) => {
        const mDate = new Date(m.timestamp * 1000);
        const dateStr = mDate.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
        if (dateStr !== lastDateStr) {
            const dateSep = document.createElement('div');
            dateSep.className = 'message-date-divider';
            dateSep.innerHTML = `<span>${dateStr}</span>`;
            els.messagesListUl.appendChild(dateSep);
            lastDateStr = dateStr;
            lastDirection = null;
        }
        
        // Message grouping: if same direction and within 60 seconds
        const isGrouped = (lastDirection === m.direction && (m.timestamp - lastTimestamp) < 60);
        appendMessage(m, isGrouped);
        lastDirection = m.direction;
        lastTimestamp = m.timestamp;
    });
    scrollToBottom();
}

// Utility functions
function isImageFile(filename) {
    const ext = filename.split('.').pop().toLowerCase();
    return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext);
}

function formatBytes(bytes, decimals = 2) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

// Append Message Bubble (with optional grouping)
function appendMessage(m, isGrouped = false) {
    const row = document.createElement('div');
    row.className = `message-row ${m.direction}${isGrouped ? ' grouped' : ''}`;
    const timeStr = new Date(m.timestamp * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    
    let tickHtml = '';
    if (m.direction === 'sent') {
        const tickClass = m.delivered ? 'read' : 'delivered';
        const tickIcon = m.delivered ? 'check-check' : 'check';
        tickHtml = `<span class="check-tick"><i data-lucide="${tickIcon}" class="message-status-icon ${tickClass}"></i></span>`;
    }
    
    let attachmentsHtml = '';
    if (m.files && m.files.length > 0) {
        m.files.forEach(f => {
            const fileKey = `${m.packet_id}_${f.id}`;
            const downloadUrl = `${serverBaseUrl}/downloads/${f.name}`;
            const isFileAvailable = f.status === 'completed' || m.direction === 'sent';
            
            if (isFileAvailable && isImageFile(f.name)) {
                const imgSrc = `${serverBaseUrl}/downloads/${f.name}`;
                attachmentsHtml += `
                    <div class="chat-image-preview" onclick="window.open('${imgSrc}')">
                        <img src="${imgSrc}" alt="${f.name}">
                        <div class="image-overlay">
                            <i data-lucide="external-link"></i>
                        </div>
                    </div>`;
            } else {
                let actionBtnHtml = '';
                let transferStatus = '';
                if (m.direction === 'received') {
                    if (f.status === 'completed') {
                        actionBtnHtml = `<button class="btn-file-action" onclick="window.open('${downloadUrl}')" title="Open file"><i data-lucide="external-link"></i></button>`;
                        transferStatus = 'Completed';
                    } else if (f.status === 'downloading') {
                        actionBtnHtml = `<div class="file-loader-progress" id="card-prog-${fileKey}">...</div>`;
                        transferStatus = 'Downloading...';
                    } else {
                        actionBtnHtml = `<button class="btn-file-action" onclick="triggerFileDownload('${m.peer_ip}', '${m.peer_port}', '${m.packet_id}', '${f.id}', '${f.name}', ${f.size})" title="Download file"><i data-lucide="download"></i></button>`;
                        transferStatus = 'Click to download';
                    }
                } else {
                    actionBtnHtml = `<button class="btn-file-action" onclick="window.open('${serverBaseUrl}/downloads/${f.name}')" title="Open file"><i data-lucide="external-link"></i></button>`;
                    transferStatus = 'Sent';
                }
                const fileIcon = isImageFile(f.name) ? 'image' : (f.name.endsWith('.zip') || f.name.endsWith('.rar') ? 'archive' : 'file-text');
                const fileClass = isImageFile(f.name) ? 'img' : (f.name.endsWith('.zip') || f.name.endsWith('.rar') ? 'zip' : '');
                attachmentsHtml += `
                    <div class="file-attachment-card" id="attachment-card-${fileKey}">
                        <div class="file-icon-badge ${fileClass}"><i data-lucide="${fileIcon}"></i></div>
                        <div class="file-details">
                            <h5 title="${f.name}">${f.name}</h5>
                            <p>${formatBytes(f.size)} • <span class="card-status-text">${transferStatus}</span></p>
                        </div>
                        <div class="file-actions-wrapper" id="card-action-${fileKey}">${actionBtnHtml}</div>
                    </div>`;
            }
        });
    }
    
    row.innerHTML = `
        <div class="message-bubble" data-msg-packet-id="${m.packet_id || m.id}">
            <div class="message-text">${escapeHtml(m.text)}</div>
            ${attachmentsHtml}
            <div class="message-meta">
                <span class="message-time">${timeStr}</span>
                ${tickHtml}
            </div>
        </div>`;
    els.messagesListUl.appendChild(row);
    lucide.createIcons();
}

function triggerFileDownload(peerIp, peerPort, packetId, fileId, filename, fileSize) {
    ws.send(JSON.stringify({
        type: 'download_file', peer_ip: peerIp, peer_port: parseInt(peerPort),
        packet_id: packetId, file_id: fileId, filename: filename, file_size: fileSize
    }));
    const fileKey = `${packetId}_${fileId}`;
    const card = document.getElementById(`attachment-card-${fileKey}`);
    if (card) {
        card.querySelector('.card-status-text').innerText = 'Starting...';
        const actionArea = document.getElementById(`card-action-${fileKey}`);
        actionArea.innerHTML = '<i data-lucide="loader" class="animate-spin"></i>';
        lucide.createIcons();
    }
}

// File transfer progress
function updateTransferProgress(data) {
    const pk = data.packet_id;
    const fid = data.file_id;
    const fileKey = `${pk}_${fid}`;
    const cardStatusText = document.querySelector(`#attachment-card-${fileKey} .card-status-text`);
    const cardAction = document.getElementById(`card-action-${fileKey}`);
    const transList = els.transfersList;
    els.emptyTransfers.classList.add('hidden');
    
    let transItem = document.getElementById(`transfer-item-${fileKey}`);
    if (!transItem) {
        transItem = document.createElement('div');
        transItem.id = `transfer-item-${fileKey}`;
        transItem.className = 'transfer-item';
        transList.prepend(transItem);
    }
    
    const dirText = data.transfer_type === 'download' ? 'Download' : 'Upload';
    const speedKb = data.speed ? (data.speed / 1024).toFixed(1) + ' KB/s' : '0 KB/s';
    const card = document.getElementById(`attachment-card-${fileKey}`);
    
    if (data.status === 'downloading' || data.status === 'uploading') {
        const prog = data.progress || 0;
        if (card) { card.style.setProperty('--progress-pct', prog + '%'); card.classList.remove('failed'); }
        if (cardStatusText) cardStatusText.innerText = `${prog}% • ${speedKb}`;
        if (cardAction && !cardAction.querySelector('.animate-spin')) {
            cardAction.innerHTML = '<i data-lucide="loader" class="animate-spin"></i>';
            lucide.createIcons();
        }
        const iconType = data.transfer_type === 'download' ? 'arrow-down-left' : 'arrow-up-right';
        const fillClass = data.transfer_type === 'download' ? 'downloading' : 'uploading';
        transItem.className = 'transfer-item active';
        transItem.innerHTML = `
            <div class="transfer-icon ${data.transfer_type}">
                <i data-lucide="${iconType}"></i>
            </div>
            <div class="transfer-details">
                <div class="transfer-name" title="${data.filename || 'File'}">${data.filename || 'File'}</div>
                <div class="transfer-stats">
                    <span class="transfer-speed">${speedKb}</span>
                    <span>${prog}% • ${dirText}</span>
                </div>
                <div class="transfer-bar">
                    <div class="transfer-bar-fill ${fillClass}" style="width: ${prog}%"></div>
                </div>
            </div>`;
    } else if (data.status === 'completed') {
        if (card) { card.style.setProperty('--progress-pct', '100%'); card.classList.remove('failed'); }
        if (cardStatusText) cardStatusText.innerText = 'Completed';
        if (cardAction) {
            const dlUrl = `${serverBaseUrl}/downloads/${data.filename || ''}`;
            cardAction.innerHTML = `<button class="btn-file-action" onclick="window.open('${dlUrl || '#'}')" title="Open file"><i data-lucide="external-link"></i></button>`;
        }
        const iconType = data.transfer_type === 'download' ? 'arrow-down-left' : 'arrow-up-right';
        transItem.className = 'transfer-item completed';
        transItem.innerHTML = `
            <div class="transfer-icon ${data.transfer_type}">
                <i data-lucide="${iconType}"></i>
            </div>
            <div class="transfer-details">
                <div class="transfer-name" title="${data.filename || 'File'}">${data.filename || 'File'}</div>
                <div class="transfer-stats">
                    <span>100% • ${dirText}</span>
                    <span>Completed</span>
                </div>
                <div class="transfer-bar">
                    <div class="transfer-bar-fill complete" style="width: 100%"></div>
                </div>
            </div>`;
        
        // Render messages again if downloaded file was an image to load inline preview
        if (activePeerKey) {
            setTimeout(renderMessages, 500);
        }
    } else if (data.status === 'failed') {
        if (card) { card.classList.add('failed'); card.style.setProperty('--progress-pct', '0%'); }
        if (cardStatusText) cardStatusText.innerText = 'Failed';
        if (cardAction) {
            cardAction.innerHTML = `<button class="btn-file-action" onclick="location.reload()" title="Retry"><i data-lucide="refresh-cw"></i></button>`;
        }
        const iconType = data.transfer_type === 'download' ? 'arrow-down-left' : 'arrow-up-right';
        transItem.className = 'transfer-item failed';
        transItem.innerHTML = `
            <div class="transfer-icon ${data.transfer_type}">
                <i data-lucide="${iconType}"></i>
            </div>
            <div class="transfer-details">
                <div class="transfer-name" title="${data.filename || 'File'}">${data.filename || 'File'}</div>
                <div class="transfer-stats">
                    <span style="color: var(--accent-red)">${data.error || 'Failed'}</span>
                    <span>${dirText}</span>
                </div>
                <div class="transfer-bar">
                    <div class="transfer-bar-fill error" style="width: 0%"></div>
                </div>
            </div>`;
    }
    lucide.createIcons();
}

// Send Message text & attachments
async function sendMessage() {
    if (!activePeerKey) return;
    const text = els.chatInput.value.trim();
    if (text === '' && pendingAttachments.length === 0) return;
    
    const parts = activePeerKey.split(':');
    const peerIp = parts[0];
    const peerPort = parseInt(parts[1]);
    
    const files = pendingAttachments.map(f => ({
        filename: f.filename, size: f.size, mtime: f.mtime, path: f.path
    }));
    
    ws.send(JSON.stringify({
        type: 'send_message', peer_ip: peerIp, peer_port: peerPort, text: text, files: files
    }));
    
    els.chatInput.value = '';
    pendingAttachments = [];
    hideAttachmentPreview();
    soundEffects.play('send');
}

// Upload file to Backend (Pre-Send Attachment buffer)
async function uploadAttachmentFile(file) {
    const formData = new FormData();
    formData.append('file', file);
    
    try {
        showToast(`Uploading attachment: ${file.name}...`, "upload");
        const res = await fetch(`${serverBaseUrl}/upload_shared`, {
            method: 'POST', body: formData
        });
        const data = await res.json();
        if (data.success) {
            pendingAttachments.push(data);
            showAttachmentPreview();
        } else {
            showToast(`Upload failed: ${data.error}`, "alert-triangle");
        }
    } catch (e) {
        showToast(`Upload failed: network error`, "alert-triangle");
        console.error(e);
    }
}

function showAttachmentPreview() {
    els.attachmentPreview.classList.remove('hidden');
    els.previewFilesList.innerHTML = '';
    pendingAttachments.forEach(f => {
        const chip = document.createElement('div');
        chip.className = 'preview-file-chip';
        chip.innerHTML = `<i data-lucide="file-check"></i> <span>${f.filename} (${formatBytes(f.size)})</span>`;
        els.previewFilesList.appendChild(chip);
    });
    lucide.createIcons();
}

function hideAttachmentPreview() {
    els.attachmentPreview.classList.add('hidden');
    els.previewFilesList.innerHTML = '';
}

// Event Bindings setup
function setupEventBindings() {
    // Sidebar Tabs
    els.tabChats.onclick = () => switchSidebarTab('chats');
    els.tabActive.onclick = () => switchSidebarTab('active');
    
    // Send button
    els.btnSend.onclick = sendMessage;
    
    // Input enter key
    els.chatInput.onkeydown = (e) => {
        if (e.key === 'Enter') sendMessage();
    };
    
    // Network scan button
    els.btnScan.onclick = () => {
        ws.send(JSON.stringify({ type: 'scan_network' }));
    };
    
    // Toggle Settings panel
    els.btnToggleSettings.onclick = () => {
        els.rightPanel.classList.toggle('collapsed');
        els.rightPanel.classList.toggle('open');
        els.rightPanelTitle.innerText = "Configuration Settings";
        document.getElementById('section-settings').classList.remove('hidden');
    };
    
    els.btnCloseRight.onclick = () => {
        els.rightPanel.classList.add('collapsed');
        els.rightPanel.classList.remove('open');
    };
    
    // Quick status Selector dropdown
    els.quickStatus.onchange = () => {
        const newStatus = els.quickStatus.value;
        ws.send(JSON.stringify({ type: 'update_settings', config: { status: newStatus } }));
    };
    
    // Search peer filtering
    els.peerSearch.oninput = renderPeers;
    
    // Settings Save
    els.btnSaveSettings.onclick = () => {
        const username = els.settingsUsername.value.trim();
        const absence = els.settingsAbsence.value.trim();
        const broadcast = els.settingsToggleBroadcast.checked;
        const isMaster = els.settingsIsMaster.checked;
        const masterIp = els.settingsMasterIp.value.trim();
        
        const bIps = broadcast ? ['255.255.255.255'] : [];
        manualIps.forEach(ip => { if (!bIps.includes(ip)) bIps.push(ip); });
        
        ws.send(JSON.stringify({
            type: 'update_settings',
            config: {
                username: username || 'User',
                absence_msg: absence || 'Away',
                broadcast_ips: bIps,
                is_member_master: isMaster,
                member_master_ip: masterIp
            }
        }));
    };
    
    // Add manual Broadcast IP
    els.btnAddIp.onclick = () => {
        const ip = els.inputManualIp.value.trim();
        if (ip && !manualIps.includes(ip)) {
            manualIps.push(ip);
            renderManualIps();
            els.inputManualIp.value = '';
        }
    };
    
    // Paperclip attachments triggers
    els.btnAttach.onclick = () => els.fileInput.click();
    els.btnHeaderAttach.onclick = () => els.fileInput.click();
    
    els.fileInput.onchange = () => {
        const files = els.fileInput.files;
        for (let i = 0; i < files.length; i++) {
            uploadAttachmentFile(files[i]);
        }
        els.fileInput.value = '';
    };
    
    els.btnCancelAttachments.onclick = () => {
        pendingAttachments = [];
        hideAttachmentPreview();
    };
    
    // Clear chat history
    els.btnClearChat.onclick = () => {
        if (!activePeerKey) return;
        const peerIp = activePeerKey.split(':')[0];
        if (confirm("Are you sure you want to clear chat history with this peer?")) {
            ws.send(JSON.stringify({ type: 'clear_chat', peer_ip: peerIp }));
        }
    };
    
    // Clear transfers panel
    els.btnClearTransfers.onclick = () => {
        document.querySelectorAll('.transfer-item:not(.active)').forEach(el => el.remove());
        if (els.transfersList.children.length === 1) {
            els.emptyTransfers.classList.remove('hidden');
        }
    };
    
    // Drag & Drop event zones
    const dragTarget = els.chatActive;
    
    dragTarget.ondragover = (e) => {
        e.preventDefault();
        els.dropOverlay.classList.remove('hidden');
    };
    
    els.dropOverlay.ondragleave = (e) => {
        e.preventDefault();
        els.dropOverlay.classList.add('hidden');
    };
    
    els.dropOverlay.ondrop = (e) => {
        e.preventDefault();
        els.dropOverlay.classList.add('hidden');
        const files = e.dataTransfer.files;
        for (let i = 0; i < files.length; i++) {
            uploadAttachmentFile(files[i]);
        }
    };
}

// Generate a premium gradient based on username hash
const AVATAR_GRADIENTS = [
    'linear-gradient(135deg, #FF512F 0%, #DD2476 100%)',
    'linear-gradient(135deg, #185a9d 0%, #0c2540 100%)',
    'linear-gradient(135deg, #11998e 0%, #38ef7d 100%)',
    'linear-gradient(135deg, #8A2387 0%, #E94057 50%, #F27121 100%)',
    'linear-gradient(135deg, #4776E6 0%, #8E54E9 100%)',
    'linear-gradient(135deg, #F3904F 0%, #3B4371 100%)',
    'linear-gradient(135deg, #30CFD0 0%, #330867 100%)',
    'linear-gradient(135deg, #f857a6 0%, #ff5858 100%)'
];

function getAvatarGradient(name) {
    if (!name) return AVATAR_GRADIENTS[0];
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
        hash = name.charCodeAt(i) + ((hash << 5) - hash);
    }
    const index = Math.abs(hash) % AVATAR_GRADIENTS.length;
    return AVATAR_GRADIENTS[index];
}

// Theme Manager
function initTheme() {
    const savedTheme = localStorage.getItem('ip_chat_theme') || 'cyan';
    applyTheme(savedTheme);
    
    document.querySelectorAll('.theme-btn').forEach(btn => {
        btn.onclick = (e) => {
            const theme = e.currentTarget.getAttribute('data-theme');
            applyTheme(theme);
        };
    });
}

function applyTheme(theme) {
    document.body.classList.remove('theme-cyan', 'theme-emerald', 'theme-violet', 'theme-amber', 'theme-rose');
    document.body.classList.add(`theme-${theme}`);
    document.documentElement.setAttribute('data-theme', theme);
    
    document.querySelectorAll('.theme-btn').forEach(btn => {
        if (btn.getAttribute('data-theme') === theme) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
    
    localStorage.setItem('ip_chat_theme', theme);
}

function switchSidebarTab(tab) {
    activeSidebarTab = tab;
    if (tab === 'chats') {
        els.tabChats.classList.add('active');
        els.tabActive.classList.remove('active');
        els.chatsContainer.classList.remove('hidden');
        els.activeContainer.classList.add('hidden');
    } else {
        els.tabChats.classList.remove('active');
        els.tabActive.classList.add('active');
        els.chatsContainer.classList.add('hidden');
        els.activeContainer.classList.remove('hidden');
    }
}

// Utility Helpers
function scrollToBottom() {
    setTimeout(() => {
        els.chatMessagesBox.scrollTop = els.chatMessagesBox.scrollHeight;
    }, 50);
}

function showToast(msg, icon) {
    let type = 'success';
    if (icon === 'alert-triangle' || icon === 'x-circle') {
        type = 'error';
    } else if (icon === 'radar' || icon === 'alert-circle') {
        type = 'warning';
    }

    const toast = document.createElement('div');
    toast.className = `toast-notification toast-${type}`;
    
    let iconHtml = '';
    if (icon) {
        iconHtml = `<i data-lucide="${icon}" class="toast-icon"></i>`;
    }
    
    toast.innerHTML = `
        ${iconHtml}
        <span>${msg}</span>
        <div class="toast-progress"></div>
    `;
    
    document.body.appendChild(toast);
    if (typeof lucide !== 'undefined') lucide.createIcons();
    
    setTimeout(() => {
        toast.classList.add('toast-out');
        setTimeout(() => toast.remove(), 300);
    }, 2800);
}
