// Replaces Socket.IO with a browser-to-browser connection (PeerJS).
// The first player is the HOST: their browser runs server.js.
// Friends open the host's invite link and connect to it.

const roomCode = new URLSearchParams(location.search).get('game');
const copy = (data) => (data === undefined ? data : JSON.parse(JSON.stringify(data)));
const later = (fn) => setTimeout(fn, 0);

// Tiny event system, like socket.on / socket.emit.
function createEvents() {
    const handlers = {};
    return {
        on: (name, fn) => (handlers[name] ||= []).push(fn),
        fire: (name, data) => (handlers[name] || []).forEach((fn) => fn(data))
    };
}

// Show the invite link or a connection problem above the board.
function notice(text) {
    document.getElementById('net-notice').textContent = text;
}

// ---------- Host: a stand-in for the Socket.IO server ----------
function createHostServer() {
    const events = createEvents();
    const sockets = new Map();
    const server = {
        on: events.on,
        emit: (name, data) => sockets.forEach((s) => s.emit(name, data)),
        to: (room) => ({
            emit: (name, data) => sockets.forEach((s) => s.rooms.has(room) && s.emit(name, data))
        })
    };

    // Add one player; "send" delivers a message to that player.
    server.addPlayer = (id, send) => {
        const incoming = createEvents();
        const socket = {
            id,
            username: `Guest-${id.slice(-4)}`,
            rooms: new Set(),
            on: incoming.on,
            emit: (name, data) => send(name, copy(data)),
            join: (room) => socket.rooms.add(room),
            leave: (room) => socket.rooms.delete(room),
            request: { session: {} }
        };
        sockets.set(id, socket);
        events.fire('connection', socket);
        return {
            receive: (name, data) => incoming.fire(name, copy(data)),
            remove: () => {
                if (sockets.delete(id)) incoming.fire('disconnect');
            }
        };
    };
    return server;
}

// ---------- Client: what game.js gets when it calls io() ----------
// Remember the name in this tab, so a refresh can reclaim a held seat.
let savedName = '';
try { savedName = sessionStorage.getItem('playerName') || ''; } catch {}
window.INITIAL_USERNAME = savedName;

window.io = function () {
    const events = createEvents();
    const waiting = [];
    let send = null;
    const socket = {
        on: events.on,
        emit: (name, data) => {
            if (name === 'setPlayerName') {
                try { sessionStorage.setItem('playerName', data); } catch {}
            }
            if (send) send(name, data);
            else waiting.push([name, data]);
        }
    };
    const ready = (sendFn) => {
        send = sendFn;
        events.fire('connect');
        waiting.splice(0).forEach(([name, data]) => send(name, data));
    };

    // Wait until the page and all scripts have loaded.
    window.addEventListener('DOMContentLoaded', () => {
        document.getElementById('playerName').value = savedName;
        if (roomCode) joinHost(roomCode, events, ready);
        else startHost(events, ready);
    });
    return socket;
};

function startHost(events, ready) {
    const server = createHostServer();
    startGameServer(server);

    // The host plays through the same server, without the network.
    const me = server.addPlayer('host', (name, data) => later(() => events.fire(name, data)));
    ready((name, data) => later(() => me.receive(name, data)));

    const code = Math.random().toString(36).slice(2, 8);
    const peer = new Peer(`checkers-${code}`);
    peer.on('open', () => {
        const link = `${location.origin}${location.pathname}?game=${code}`;
        notice(`Invite link (keep this tab open): ${link}`);
    });
    peer.on('error', (error) => notice(`Connection problem: ${error.type}`));
    peer.on('connection', (conn) => {
        conn.on('open', () => {
            const player = server.addPlayer(conn.peer, (name, data) => {
                if (conn.open) conn.send({ name, data });
            });
            conn.on('data', (msg) => {
                if (msg.name === 'bye') player.remove();
                else player.receive(msg.name, msg.data);
            });
            conn.on('close', player.remove);
        });
    });
}

function joinHost(code, events, ready) {
    notice('Connecting to the host...');
    const peer = new Peer();
    peer.on('error', () => notice('Could not connect. Ask the host for a new invite link.'));
    peer.on('open', () => {
        const conn = peer.connect(`checkers-${code}`, { serialization: 'json', reliable: true });
        conn.on('open', () => {
            notice('');
            conn.on('data', (msg) => events.fire(msg.name, msg.data));
            ready((name, data) => conn.send({ name, data }));
        });
        conn.on('close', () => {
            notice('The host left, so this game has ended.');
            events.fire('disconnect');
        });
        window.addEventListener('pagehide', () => conn.open && conn.send({ name: 'bye' }));
    });
}
