// Match history and record, saved in this browser. Nothing is auto-deleted.
(function () {
    const KEY = 'checkers-history';
    const read = (store, key, fallback) => {
        try { return JSON.parse(store.getItem(key)) ?? fallback; } catch { return fallback; }
    };
    const write = (store, key, value) => {
        try { store.setItem(key, JSON.stringify(value)); } catch {}
    };
    let history = read(localStorage, KEY, []);
    let side = 0;

    function render() {
        const count = (result) => history.filter((match) => match.result === result).length;
        document.getElementById('record').textContent =
            `Record: ${count('Win')} W - ${count('Loss')} L - ${count('Draw')} D`;
        document.getElementById('history-list').replaceChildren(...history.map((match) => {
            const card = document.createElement('div');
            card.className = 'match-card';
            card.textContent = `${match.result} vs ${match.opponent} (${match.date})`;
            return card;
        }));
    }

    function track(game) {
        if (!side) return; // Spectators have no record.
        let current = read(sessionStorage, 'checkers-current', {});
        const opponent = game.seatedPlayers[String(-side)];
        if (!game.winnerName) {
            if (!game.matchStarted) return;
            current = { id: game.gameId, side, opponent };
            write(sessionStorage, 'checkers-current', current);
            return;
        }
        // Only count a game this tab actually played, and only once.
        const key = `${game.gameId}:${side}`;
        if (current.id !== game.gameId || current.side !== side || history.some((m) => m.key === key)) return;
        const mine = side === -1 ? 'Black' : 'Red';
        history.unshift({
            key,
            result: game.winnerName === 'Draw' ? 'Draw' : game.winnerName === mine ? 'Win' : 'Loss',
            opponent: opponent || current.opponent,
            date: new Date().toLocaleDateString()
        });
        write(localStorage, KEY, history);
        render();
    }

    // Listen to the same messages game.js receives.
    const connect = window.io;
    window.io = (...args) => {
        const socket = connect(...args);
        socket.on('seatAssigned', ({ seatSide }) => (side = seatSide));
        socket.on('gameState', track);
        return socket;
    };

    window.addEventListener('DOMContentLoaded', () => {
        render();
        document.getElementById('new-match').addEventListener('click', () => {
            location.href = location.pathname;
        });
        document.getElementById('join-form').addEventListener('submit', (event) => {
            event.preventDefault();
            const code = document.getElementById('join-code').value.trim().toLowerCase();
            if (code) location.href = `${location.pathname}?game=${encodeURIComponent(code)}`;
        });
    });
})();
