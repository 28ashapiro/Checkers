// Import Express to serve routes and static assets.
const express = require('express');
// Import express-session to persist player usernames across requests.
const session = require('express-session');
// Import dotenv to read PORT, SESSION_SECRET, and CLIENT_ORIGIN from .env.
const dotenv = require('dotenv');
// Import path for cross-platform folder resolution.
const path = require('path');
// Import Node's http module so Socket.IO can attach to the server.
const http = require('http');
// Import Socket.IO Server for real-time rooms, moves, presence, and chat.
const { Server } = require('socket.io');

// Load .env variables quietly.
dotenv.config({ quiet: true });

// Create the Express app and resolve the listening port.
const app = express();
const serverPort = process.env.PORT || 3000;

// Create the HTTP server and attach Socket.IO with CORS support for online hosting.
const httpServer = http.createServer(app);
const socketServer = new Server(httpServer, {
    cors: {
        origin: process.env.CLIENT_ORIGIN || true,
        methods: ['GET', 'POST']
    }
});

// Board size and the one permanent lobby room (players can create more).
// Use an empty array [] if you want no permanent rooms at all.
const BOARD_SIZE = 8;
const DEFAULT_ROOMS = ['general'];

// Chess-style clock: time each player starts with (5 minutes).
const TIME_PER_PLAYER_MS = 5 * 60 * 1000;
// Custom rooms that stay empty this long are deleted (60 seconds).
const EMPTY_ROOM_DELETE_MS = 60 * 1000;
// Pending delete timers, keyed by room name.
const emptyRoomTimers = new Map();

// Configure EJS views, static /public folder, and URL-encoded form parsing.
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: true }));

// Session middleware shared between Express routes and Socket.IO.
const sessionMiddleware = session({
    secret: process.env.SESSION_SECRET || 'local-development-secret-change-before-deployment',
    resave: false,
    saveUninitialized: false
});
app.use(sessionMiddleware);
socketServer.engine.use(sessionMiddleware);

// Expose default template locals to all EJS pages.
app.use((req, res, next) => {
    res.locals.currentUser = req.session.username || null;
    res.locals.message = null;
    next();
});

// Build the starting 8x8 board (0 = empty, -1 = Black, 1 = Red, +/-2 = Kings).
function createInitialBoard() {
    return Array.from({ length: BOARD_SIZE }, (_, rowIndex) =>
        Array.from({ length: BOARD_SIZE }, (_, colIndex) => {
            if ((rowIndex + colIndex) % 2 === 1) {
                if (rowIndex < 3) return -1;
                if (rowIndex > 4) return 1;
            }
            return 0;
        })
    );
}

// Initialize a fresh game state for a room.
function createRoomGame() {
    return {
        board: createInitialBoard(),
        currentTurnPlayer: -1,
        requiredJumpOrigin: null,
        winnerName: null,
        // Stays false until both seats hold players who submitted a valid name.
        matchStarted: false,
        // Why the game ended ('time' when someone's clock ran out).
        winReason: null,
        // Time left per side in ms (-1 = Black, 1 = Red).
        clocks: { '-1': TIME_PER_PLAYER_MS, '1': TIME_PER_PLAYER_MS },
        // Timestamp when the current turn's clock started (null = clock paused).
        clockStartedAt: null,
        // Server timer that fires if the running clock hits zero.
        clockTimeout: null,
        // Each seat stores { socketId, username, ready } or null when open.
        seats: { '-1': null, '1': null }
    };
}

// Per-room online users (Map of socketId -> user) and game states.
// Maps (not plain objects) so rooms can be added at runtime by "Create Match".
const roomOnlineUsers = new Map(DEFAULT_ROOMS.map((room) => [room, new Map()]));
const roomGamesByName = new Map(DEFAULT_ROOMS.map((room) => [room, createRoomGame()]));

// Create a room's game + user list if it doesn't exist yet.
function ensureRoomExists(roomName) {
    if (!roomGamesByName.has(roomName)) {
        roomGamesByName.set(roomName, createRoomGame());
        roomOnlineUsers.set(roomName, new Map());
    }
}

// A valid name is 1-25 characters and not an auto-generated "Guest-xxxx" name.
function isValidPlayerName(name) {
    if (typeof name !== 'string') return false;
    const cleaned = name.trim();
    return cleaned.length > 0 && cleaned.length <= 25 && !/^Guest-/i.test(cleaned);
}

// True only when both Black and Red seats are filled by "ready" (named) players.
function hasBothNamedPlayers(game) {
    const black = game.seats['-1'];
    const red = game.seats['1'];
    return Boolean(black && red && black.ready && red.ready);
}

// Check whether pieceValue belongs to playerSide (-1 = Black, 1 = Red).
function isPieceOwnedByPlayer(pieceValue, playerSide) {
    return playerSide === 1 ? pieceValue > 0 : pieceValue < 0;
}

// Compute legal moves for one piece (prioritizes jumps when available).
function getMovesForPiece(boardGrid, originRow, originCol, jumpsOnly = false) {
    const pieceValue = boardGrid[originRow][originCol];
    if (!pieceValue) return [];

    const isKingPiece = Math.abs(pieceValue) === 2;
    const allowedDirections = isKingPiece
        ? [[-1, -1], [-1, 1], [1, -1], [1, 1]]
        : pieceValue > 0
            ? [[-1, -1], [-1, 1]]
            : [[1, -1], [1, 1]];

    const captureJumps = [];
    const normalSteps = [];
    const pieceOwner = pieceValue > 0 ? 1 : -1;

    for (const [rowStep, colStep] of allowedDirections) {
        const jumpTargetRow = originRow + rowStep * 2;
        const jumpTargetCol = originCol + colStep * 2;
        const jumpedRow = originRow + rowStep;
        const jumpedCol = originCol + colStep;

        if (
            jumpTargetRow >= 0 && jumpTargetRow < BOARD_SIZE &&
            jumpTargetCol >= 0 && jumpTargetCol < BOARD_SIZE &&
            boardGrid[jumpTargetRow][jumpTargetCol] === 0 &&
            boardGrid[jumpedRow][jumpedCol] !== 0 &&
            !isPieceOwnedByPlayer(boardGrid[jumpedRow][jumpedCol], pieceOwner)
        ) {
            captureJumps.push({
                fromRow: originRow,
                fromCol: originCol,
                toRow: jumpTargetRow,
                toCol: jumpTargetCol,
                moveType: 'jump',
                capturedRow: jumpedRow,
                capturedCol: jumpedCol
            });
        }

        const stepTargetRow = originRow + rowStep;
        const stepTargetCol = originCol + colStep;
        if (
            !jumpsOnly &&
            stepTargetRow >= 0 && stepTargetRow < BOARD_SIZE &&
            stepTargetCol >= 0 && stepTargetCol < BOARD_SIZE &&
            boardGrid[stepTargetRow][stepTargetCol] === 0
        ) {
            normalSteps.push({
                fromRow: originRow,
                fromCol: originCol,
                toRow: stepTargetRow,
                toCol: stepTargetCol,
                moveType: 'move'
            });
        }
    }

    return captureJumps.length > 0 ? captureJumps : (jumpsOnly ? [] : normalSteps);
}

// Compute all legal moves for a player (enforces mandatory captures and multi-jump locks).
function getAllLegalMoves(boardGrid, playerSide, requiredOrigin = null) {
    if (requiredOrigin) {
        return getMovesForPiece(boardGrid, requiredOrigin.row, requiredOrigin.col, true);
    }

    const allJumps = [];
    const allSteps = [];
    for (let rowIndex = 0; rowIndex < BOARD_SIZE; rowIndex++) {
        for (let colIndex = 0; colIndex < BOARD_SIZE; colIndex++) {
            if (!isPieceOwnedByPlayer(boardGrid[rowIndex][colIndex], playerSide)) continue;
            for (const move of getMovesForPiece(boardGrid, rowIndex, colIndex, false)) {
                if (move.moveType === 'jump') allJumps.push(move);
                else allSteps.push(move);
            }
        }
    }
    return allJumps.length > 0 ? allJumps : allSteps;
}

// Serialize one room's game snapshot for clients (only ready players' names are shown).
function buildGameSnapshot(roomName) {
    const game = roomGamesByName.get(roomName);
    return {
        roomName,
        board: game.board,
        currentTurnPlayer: game.currentTurnPlayer,
        requiredJumpOrigin: game.requiredJumpOrigin,
        winnerName: game.winnerName,
        winReason: game.winReason,
        matchStarted: game.matchStarted,
        // Live time left for each side, and whether a clock is currently ticking.
        clocks: getClockSnapshot(game),
        clockRunning: game.clockStartedAt !== null,
        seatedPlayers: {
            '-1': game.seats['-1']?.ready ? game.seats['-1'].username : null,
            '1': game.seats['1']?.ready ? game.seats['1'].username : null
        }
    };
}

// Broadcast the left-side match list (default + custom rooms) to all connected sockets.
function broadcastMatchList() {
    const matches = Array.from(roomGamesByName.keys()).map((roomName) => {
        const game = roomGamesByName.get(roomName);
        return {
            roomName,
            blackPlayer: game.seats['-1']?.ready ? game.seats['-1'].username : null,
            redPlayer: game.seats['1']?.ready ? game.seats['1'].username : null,
            matchStarted: game.matchStarted,
            onlineCount: roomOnlineUsers.get(roomName).size,
            winnerName: game.winnerName
        };
    });
    socketServer.emit('matchListUpdate', matches);
}

// Current time left for both sides (includes time elapsed on the running clock).
function getClockSnapshot(game) {
    const clocks = { ...game.clocks };
    if (game.clockStartedAt !== null) {
        const side = String(game.currentTurnPlayer);
        clocks[side] = Math.max(0, clocks[side] - (Date.now() - game.clockStartedAt));
    }
    return clocks;
}

// Pause the clock and subtract the elapsed time from the side that was running.
// Call this BEFORE switching turns.
function stopClock(game) {
    if (game.clockTimeout) {
        clearTimeout(game.clockTimeout);
        game.clockTimeout = null;
    }
    if (game.clockStartedAt !== null) {
        const side = String(game.currentTurnPlayer);
        game.clocks[side] = Math.max(0, game.clocks[side] - (Date.now() - game.clockStartedAt));
        game.clockStartedAt = null;
    }
}

// Start the current player's clock and set a timer for when it runs out.
function startClock(roomName) {
    const game = roomGamesByName.get(roomName);
    if (!game || game.clockStartedAt !== null) return;
    game.clockStartedAt = Date.now();
    const side = String(game.currentTurnPlayer);
    game.clockTimeout = setTimeout(() => handleClockTimeout(roomName), game.clocks[side]);
}

// The running player ran out of time: the opponent wins.
function handleClockTimeout(roomName) {
    const game = roomGamesByName.get(roomName);
    if (!game || game.winnerName) return;
    const loserSide = game.currentTurnPlayer;
    stopClock(game);
    game.winnerName = loserSide === 1 ? 'Black' : 'Red';
    game.winReason = 'time';
    broadcastRoomUpdate(roomName);
}

// Cancel a pending "delete empty room" timer.
function cancelEmptyRoomTimer(roomName) {
    clearTimeout(emptyRoomTimers.get(roomName));
    emptyRoomTimers.delete(roomName);
}

// Delete a custom room if it stays empty for EMPTY_ROOM_DELETE_MS.
function scheduleEmptyRoomCleanup(roomName) {
    if (DEFAULT_ROOMS.includes(roomName)) return;
    cancelEmptyRoomTimer(roomName);
    const timer = setTimeout(() => {
        emptyRoomTimers.delete(roomName);
        const users = roomOnlineUsers.get(roomName);
        if (!users || users.size > 0) return;
        const game = roomGamesByName.get(roomName);
        if (game) stopClock(game);
        roomGamesByName.delete(roomName);
        roomOnlineUsers.delete(roomName);
        broadcastMatchList();
    }, EMPTY_ROOM_DELETE_MS);
    emptyRoomTimers.set(roomName, timer);
}

// Emit presence, board state, and match list updates.
// The clock runs only while a match is active, and pauses otherwise
// (for example if a player leaves or the game ends).
function broadcastRoomUpdate(roomName) {
    const game = roomGamesByName.get(roomName);
    if (game.matchStarted && !game.winnerName) startClock(roomName);
    else stopClock(game);

    socketServer.to(roomName).emit('roomUserList', Array.from(roomOnlineUsers.get(roomName).values()));
    socketServer.to(roomName).emit('gameState', buildGameSnapshot(roomName));
    broadcastMatchList();
}

// Assign Black (-1), Red (1), or Spectator (0) to the joining socket.
// A seat is "ready" right away only if the player already has a submitted (non-Guest) name.
function assignSeatToSocket(roomName, socket) {
    const game = roomGamesByName.get(roomName);
    const ready = isValidPlayerName(socket.username);
    let seatSide = 0;

    if (game.seats['-1']?.socketId === socket.id) {
        seatSide = -1;
    } else if (game.seats['1']?.socketId === socket.id) {
        seatSide = 1;
    } else if (!game.seats['-1']) {
        game.seats['-1'] = { socketId: socket.id, username: socket.username, ready };
        seatSide = -1;
    } else if (!game.seats['1']) {
        game.seats['1'] = { socketId: socket.id, username: socket.username, ready };
        seatSide = 1;
    }

    game.matchStarted = hasBothNamedPlayers(game);
    return seatSide;
}

// Free a player's seat when they leave or disconnect (this also pauses the match).
function releaseSeatForSocket(roomName, socketId) {
    const game = roomGamesByName.get(roomName);
    if (!game) return;
    if (game.seats['-1']?.socketId === socketId) game.seats['-1'] = null;
    if (game.seats['1']?.socketId === socketId) game.seats['1'] = null;
    game.matchStarted = hasBothNamedPlayers(game);
}

// Save submitted player name into session and render game.ejs.
app.post('/', (req, res) => {
    const cleanedName = (req.body.playerName || '').trim().slice(0, 25);
    req.session.username = cleanedName || 'Guest';
    res.render('game', { title: 'Checkers', username: req.session.username });
});

// Render game.ejs on initial load.
app.get('/', (req, res) => {
    res.render('game', { title: 'Checkers', username: req.session.username || '' });
});

// Attach default username from session (or Guest fallback) to each socket.
socketServer.use((socket, next) => {
    const userSession = socket.request.session;
    socket.username = (userSession && userSession.username)
        ? userSession.username
        : `Guest-${socket.id.slice(0, 4)}`;
    next();
});

// Handle Socket.IO connections and events.
socketServer.on('connection', (socket) => {
    // Join/switch rooms and sync online name + seat.
    socket.on('joinRoom', async (joinPayload = 'general') => {
        const requestedRoom = typeof joinPayload === 'string'
            ? joinPayload
            : joinPayload.roomName || 'general';
        const requestedName = typeof joinPayload === 'object' && joinPayload.username
            ? String(joinPayload.username).trim().slice(0, 25)
            : '';

        // Rooms are valid if they are defaults or were created with "Create Match".
        if (!roomGamesByName.has(requestedRoom)) {
            socket.emit('gameError', 'Invalid room.');
            return;
        }
        if (requestedName) socket.username = requestedName;

        // Leave the previous room (free seat + presence).
        const previousRoom = socket.currentRoom;
        if (previousRoom && previousRoom !== requestedRoom) {
            await socket.leave(previousRoom);
            roomOnlineUsers.get(previousRoom)?.delete(socket.id);
            releaseSeatForSocket(previousRoom, socket.id);
            broadcastRoomUpdate(previousRoom);
            // Start the delete timer if that custom room is now empty.
            if (roomOnlineUsers.get(previousRoom).size === 0) scheduleEmptyRoomCleanup(previousRoom);
        }

        // Join the new room and take a seat if one is open.
        // Someone is here now, so cancel any pending delete.
        cancelEmptyRoomTimer(requestedRoom);
        await socket.join(requestedRoom);
        socket.currentRoom = requestedRoom;
        roomOnlineUsers.get(requestedRoom).set(socket.id, {
            socketId: socket.id,
            username: socket.username,
            isOnline: true
        });

        const assignedSeat = assignSeatToSocket(requestedRoom, socket);
        socket.emit('seatAssigned', { roomName: requestedRoom, seatSide: assignedSeat });
        broadcastRoomUpdate(requestedRoom);
    });

    // Create a new match room; the client then joins it via "joinRoom".
    socket.on('createMatch', (rawRoomName) => {
        // Clean the name into a safe, lowercase room id (letters, numbers, - and _).
        const cleaned = String(rawRoomName || '')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9-_]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 24);

        if (!cleaned) {
            socket.emit('gameError', 'Enter a valid match name.');
            return;
        }
        if (roomGamesByName.has(cleaned)) {
            socket.emit('gameError', 'That match already exists.');
            return;
        }

        ensureRoomExists(cleaned);
        // If nobody ever joins, the room is removed after the timer (joining cancels it).
        scheduleEmptyRoomCleanup(cleaned);
        socket.emit('matchCreated', { roomName: cleaned });
        broadcastMatchList();
    });

    // Player submits their name to lock their seat and mark themselves ready.
    socket.on('setPlayerName', (rawName) => {
        const roomName = socket.currentRoom;
        if (!roomName || !isValidPlayerName(rawName)) {
            socket.emit('gameError', 'Please enter a valid player name (1-25 chars).');
            return;
        }

        // Save the name on the socket and in the session.
        const cleanedName = rawName.trim().slice(0, 25);
        socket.username = cleanedName;
        if (socket.request.session) {
            socket.request.session.username = cleanedName;
        }

        // Update the online list entry.
        const usersMap = roomOnlineUsers.get(roomName);
        if (usersMap?.has(socket.id)) {
            usersMap.set(socket.id, { socketId: socket.id, username: cleanedName, isOnline: true });
        }

        // If this socket holds a seat, update its name and mark it ready.
        const game = roomGamesByName.get(roomName);
        for (const side of ['-1', '1']) {
            if (game.seats[side]?.socketId === socket.id) {
                game.seats[side].username = cleanedName;
                game.seats[side].ready = true;
            }
        }

        // The match starts only once both seats are ready.
        game.matchStarted = hasBothNamedPlayers(game);
        broadcastRoomUpdate(roomName);
    });

    // Validate and apply a checkers move on the server.
    socket.on('checkersMove', (requestedMove) => {
        const roomName = socket.currentRoom;
        if (!roomName) return;

        const game = roomGamesByName.get(roomName);
        if (game.winnerName) return;

        // Block moves until both players have submitted names.
        if (!game.matchStarted) {
            socket.emit('gameError', 'Waiting for both players to enter their names.');
            return;
        }

        // Only the seated player whose turn it is may move.
        const senderSeat = game.seats['-1']?.socketId === socket.id ? -1
            : game.seats['1']?.socketId === socket.id ? 1
                : 0;
        if (senderSeat !== game.currentTurnPlayer) {
            socket.emit('gameError', 'Not your turn.');
            return;
        }

        // Match the requested move against the server's legal move list.
        const legalMoves = getAllLegalMoves(game.board, game.currentTurnPlayer, game.requiredJumpOrigin);
        const validatedMove = legalMoves.find(
            (move) =>
                move.fromRow === requestedMove?.fromRow &&
                move.fromCol === requestedMove?.fromCol &&
                move.toRow === requestedMove?.toRow &&
                move.toCol === requestedMove?.toCol
        );
        if (!validatedMove) {
            socket.emit('gameError', 'Illegal move.');
            return;
        }

        // Apply the move (and remove the captured piece on a jump).
        let movingPiece = game.board[validatedMove.fromRow][validatedMove.fromCol];
        game.board[validatedMove.fromRow][validatedMove.fromCol] = 0;
        if (validatedMove.moveType === 'jump') {
            game.board[validatedMove.capturedRow][validatedMove.capturedCol] = 0;
        }

        // Crown the piece when it reaches the far row.
        let wasCrowned = false;
        if (movingPiece === 1 && validatedMove.toRow === 0) {
            movingPiece = 2;
            wasCrowned = true;
        } else if (movingPiece === -1 && validatedMove.toRow === BOARD_SIZE - 1) {
            movingPiece = -2;
            wasCrowned = true;
        }
        game.board[validatedMove.toRow][validatedMove.toCol] = movingPiece;

        // Multi-jump: keep the same player's turn if another jump is available.
        if (validatedMove.moveType === 'jump' && !wasCrowned) {
            const followUpJumps = getMovesForPiece(game.board, validatedMove.toRow, validatedMove.toCol, true);
            if (followUpJumps.length > 0) {
                game.requiredJumpOrigin = { row: validatedMove.toRow, col: validatedMove.toCol };
                broadcastRoomUpdate(roomName);
                return;
            }
        }

        // Switch turns; the next player wins the game for the mover if they have no legal moves.
        game.requiredJumpOrigin = null;
        // Stop the mover's clock before the turn flips (the next clock starts in the broadcast).
        stopClock(game);
        game.currentTurnPlayer *= -1;
        if (getAllLegalMoves(game.board, game.currentTurnPlayer).length === 0) {
            game.winnerName = game.currentTurnPlayer === 1 ? 'Black' : 'Red';
        }
        broadcastRoomUpdate(roomName);
    });

    // Broadcast chat messages to everyone in the current room.
    socket.on('chatMessage', (rawMessage) => {
        const roomName = socket.currentRoom;
        if (!roomName || typeof rawMessage !== 'string') return;

        const cleanMessage = rawMessage.trim();
        if (!cleanMessage || cleanMessage.length > 500) return;

        socketServer.to(roomName).emit('newChatMessage', {
            username: socket.username,
            message: cleanMessage,
            roomName
        });
    });

    // Reset the board while keeping seated (and ready) players.
    socket.on('resetGame', () => {
        const roomName = socket.currentRoom;
        if (!roomName) return;
        const oldGame = roomGamesByName.get(roomName);
        // Clear the old game's clock timer so it can't fire on the fresh game.
        stopClock(oldGame);
        const currentSeats = oldGame.seats;
        const freshGame = createRoomGame();
        freshGame.seats = currentSeats;
        freshGame.matchStarted = hasBothNamedPlayers(freshGame);
        roomGamesByName.set(roomName, freshGame);
        broadcastRoomUpdate(roomName);
    });

    // Clean up presence and seats on disconnect.
    socket.on('disconnect', () => {
        const roomName = socket.currentRoom;
        if (!roomName) return;
        roomOnlineUsers.get(roomName)?.delete(socket.id);
        releaseSeatForSocket(roomName, socket.id);
        broadcastRoomUpdate(roomName);
        // Start the delete timer if that custom room is now empty.
        if (roomOnlineUsers.get(roomName).size === 0) scheduleEmptyRoomCleanup(roomName);
    });
});

// Start HTTP + WebSocket server.
httpServer.listen(serverPort, () => {
    console.log(`hi: http://localhost:${serverPort}`);
});