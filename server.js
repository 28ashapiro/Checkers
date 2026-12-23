// Game logic copied from app.js. It runs in the host's browser.
function startGameServer(socketServer) {
const process = { env: {} }; // Browsers have no environment variables.
// Register a socket event handler that can never crash the server:
// any error (such as malformed event data) is caught and reported safely.
function safeOn(target, eventName, handler) {
    target.on(eventName, async (...args) => {
        try {
            await handler(...args);
        } catch (error) {
            console.error(`Error in "${eventName}" handler:`, error.message);
            target.emit('gameError', 'Invalid request.');
        }
    });
}
// Board size and the one permanent lobby room (players can create more).
// Use an empty array [] if you want no permanent rooms at all.
const BOARD_SIZE = 8;
const DEFAULT_ROOMS = ['general'];

// Chess-style clock: time each player starts with (5 minutes).
// (Can be overridden with environment variables, which is handy for testing.)
const TIME_PER_PLAYER_MS = Number(process.env.TIME_PER_PLAYER_MS) || 5 * 60 * 1000;
// Custom rooms that stay empty this long are deleted (60 seconds).
const EMPTY_ROOM_DELETE_MS = Number(process.env.EMPTY_ROOM_DELETE_MS) || 60 * 1000;
// Pending delete timers, keyed by room name.
const emptyRoomTimers = new Map();
// If a player leaves mid-game, they have this long to come back before the opponent wins (60 seconds).
const ABANDON_FORFEIT_MS = Number(process.env.ABANDON_FORFEIT_MS) || 60 * 1000;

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
        // Pending draw/reset offer: { type: 'draw' | 'reset', from: seatSide } or null.
        proposal: null,
        gameId: Math.random().toString(36).slice(2),
        // Set when a player leaves mid-game: { side, username, endsAt, timer } or null.
        abandon: null,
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
        gameId: game.gameId,
        board: game.board,
        currentTurnPlayer: game.currentTurnPlayer,
        requiredJumpOrigin: game.requiredJumpOrigin,
        winnerName: game.winnerName,
        winReason: game.winReason,
        matchStarted: game.matchStarted,
        // Live time left for each side, and whether a clock is currently ticking.
        clocks: getClockSnapshot(game),
        clockRunning: game.clockStartedAt !== null,
        // Pending draw/reset offer, and the forfeit countdown if a player left mid-game.
        proposal: game.proposal,
        abandon: game.abandon
            ? {
                side: Number(game.abandon.side),
                username: game.abandon.username,
                remainingMs: Math.max(0, game.abandon.endsAt - Date.now())
            }
            : null,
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

// Which seat a socket holds in a game: -1 (Black), 1 (Red), or 0 (spectator).
function getSeatSide(game, socketId) {
    if (game.seats['-1']?.socketId === socketId) return -1;
    if (game.seats['1']?.socketId === socketId) return 1;
    return 0;
}

// Stop a pending forfeit countdown (the player came back, or the game was reset).
function cancelAbandon(game) {
    if (game.abandon) {
        clearTimeout(game.abandon.timer);
        game.abandon = null;
    }
}

// A player left mid-game: hold their seat and start the forfeit countdown.
function startAbandonTimer(roomName, side, username) {
    const game = roomGamesByName.get(roomName);
    cancelAbandon(game);
    game.abandon = {
        side,
        username,
        endsAt: Date.now() + ABANDON_FORFEIT_MS,
        timer: setTimeout(() => forfeitAbandonedMatch(roomName), ABANDON_FORFEIT_MS)
    };
}

// Countdown ended without the player returning: the remaining player wins.
function forfeitAbandonedMatch(roomName) {
    const game = roomGamesByName.get(roomName);
    if (!game || !game.abandon) return;
    const leftSide = Number(game.abandon.side);
    game.abandon = null;
    if (game.winnerName) return;
    game.winnerName = leftSide === -1 ? 'Red' : 'Black';
    game.winReason = 'abandon';
    game.proposal = null;
    broadcastRoomUpdate(roomName);
}

// Handle a socket leaving a room (switching rooms or disconnecting).
// Leaving a live game starts the forfeit countdown instead of just opening the seat.
function handleSeatLeave(roomName, socket) {
    const game = roomGamesByName.get(roomName);
    if (!game) return;

    const side = getSeatSide(game, socket.id);
    const wasLive = game.matchStarted && !game.winnerName;
    const leaverName = side ? game.seats[String(side)].username : null;

    releaseSeatForSocket(roomName, socket.id);
    if (!side) return; // Spectators leaving changes nothing.

    // Any pending draw/reset offer is cancelled when a player leaves.
    game.proposal = null;

    // Nobody left at the table: start a fresh game for the next players.
    if (!game.seats['-1'] && !game.seats['1']) {
        stopClock(game);
        cancelAbandon(game);
        roomGamesByName.set(roomName, createRoomGame());
        return;
    }

    if (wasLive) startAbandonTimer(roomName, String(side), leaverName);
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
        if (game) {
            stopClock(game);
            cancelAbandon(game);
        }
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

    // A seat held for a player who left mid-game can only be reclaimed by that same name.
    const held = game.abandon;
    const isHeldForSomeoneElse = (side) =>
        Boolean(held) && held.side === side && held.username !== socket.username;

    if (game.seats['-1']?.socketId === socket.id) {
        seatSide = -1;
    } else if (game.seats['1']?.socketId === socket.id) {
        seatSide = 1;
    } else if (!game.seats['-1'] && !isHeldForSomeoneElse('-1')) {
        game.seats['-1'] = { socketId: socket.id, username: socket.username, ready };
        seatSide = -1;
    } else if (!game.seats['1'] && !isHeldForSomeoneElse('1')) {
        game.seats['1'] = { socketId: socket.id, username: socket.username, ready };
        seatSide = 1;
    }

    // The player came back in time: stop the forfeit countdown.
    if (seatSide !== 0 && held && held.side === String(seatSide)) cancelAbandon(game);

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

// Handle Socket.IO connections and events.
socketServer.on('connection', (socket) => {
    // Join/switch rooms and sync online name + seat.
    safeOn(socket, 'joinRoom', async (joinPayload = 'general') => {
        // Accept a room-name string or { roomName, username }; ignore anything else.
        const payload = joinPayload && typeof joinPayload === 'object' ? joinPayload : { roomName: joinPayload };
        const requestedRoom = typeof payload.roomName === 'string' && payload.roomName
            ? payload.roomName
            : 'general';
        const requestedName = typeof payload.username === 'string'
            ? payload.username.trim().slice(0, 25)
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
            handleSeatLeave(previousRoom, socket);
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
    safeOn(socket, 'createMatch', (rawRoomName) => {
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
    safeOn(socket, 'setPlayerName', (rawName) => {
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
    safeOn(socket, 'checkersMove', (requestedMove) => {
        const roomName = socket.currentRoom;
        if (!roomName) return;

        const game = roomGamesByName.get(roomName);
        if (!game) return;

        // Reject malformed move data before reading it.
        if (!requestedMove || typeof requestedMove !== 'object') {
            socket.emit('gameError', 'Malformed move.');
            return;
        }
        if (game.winnerName) {
            socket.emit('gameError', 'The game is over.');
            return;
        }

        // Block moves until both players have submitted names.
        if (!game.matchStarted) {
            socket.emit('gameError', 'Waiting for both players to enter their names.');
            return;
        }

        // Only the seated player whose turn it is may move.
        const senderSeat = game.seats['-1']?.socketId === socket.id ? -1
            : game.seats['1']?.socketId === socket.id ? 1
                : 0;
        if (senderSeat === 0) {
            socket.emit('gameError', 'Only seated players can move.');
            return;
        }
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

        // Any pending draw/reset offer is cancelled by a move.
        game.proposal = null;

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
    safeOn(socket, 'chatMessage', (rawMessage) => {
        const roomName = socket.currentRoom;
        if (!roomName || typeof rawMessage !== 'string') return;

        const cleanMessage = rawMessage.trim();
        if (!cleanMessage || cleanMessage.length > 500) return;

        socketServer.to(roomName).emit('newChatMessage', {
            username: socket.username,
            message: cleanMessage,
            time: Date.now(),
            roomName
        });
    });

    // Resign: the resigning player loses immediately.
    safeOn(socket, 'resign', () => {
        const roomName = socket.currentRoom;
        const game = roomName && roomGamesByName.get(roomName);
        if (!game || !game.matchStarted || game.winnerName) return;
        const side = getSeatSide(game, socket.id);
        if (!side) return;

        game.winnerName = side === -1 ? 'Red' : 'Black';
        game.winReason = 'resign';
        game.proposal = null;
        broadcastRoomUpdate(roomName);
    });

    // Offer a draw or propose a reset: the opponent has to accept.
    safeOn(socket, 'proposeAction', (type) => {
        const roomName = socket.currentRoom;
        const game = roomName && roomGamesByName.get(roomName);
        if (!game || !game.matchStarted || !['draw', 'reset'].includes(type)) return;
        const side = getSeatSide(game, socket.id);
        if (!side) return;
        // Draws only make sense while the game is still going.
        if (type === 'draw' && game.winnerName) return;
        if (game.proposal) {
            socket.emit('gameError', 'There is already a pending proposal.');
            return;
        }

        game.proposal = { type, from: side };
        broadcastRoomUpdate(roomName);
    });

    // Opponent answers the pending proposal: accept applies it, decline keeps playing.
    safeOn(socket, 'respondProposal', (accepted) => {
        const roomName = socket.currentRoom;
        const game = roomName && roomGamesByName.get(roomName);
        if (!game || !game.matchStarted || !game.proposal) return;
        const side = getSeatSide(game, socket.id);
        const proposal = game.proposal;
        // Only the other seated player can answer.
        if (!side || proposal.from === side) return;
        game.proposal = null;

        if (accepted !== true) {
            broadcastRoomUpdate(roomName);
            // Sent after the update so the pop-up isn't cleared by the new game state.
            const label = proposal.type === 'draw' ? 'draw offer' : 'reset proposal';
            socketServer.to(roomName).emit('gameNotice', `${socket.username} declined the ${label}.`);
            return;
        }

        if (proposal.type === 'draw') {
            if (!game.winnerName) {
                game.winnerName = 'Draw';
                game.winReason = 'draw';
            }
        } else {
            // Reset: fresh board and clocks, same seated players.
            stopClock(game);
            cancelAbandon(game);
            const freshGame = createRoomGame();
            freshGame.seats = game.seats;
            freshGame.matchStarted = hasBothNamedPlayers(freshGame);
            roomGamesByName.set(roomName, freshGame);
        }
        broadcastRoomUpdate(roomName);
        // Tell everyone clearly that a reset happened (sent after the update so it isn't cleared).
        if (proposal.type === 'reset') {
            socketServer.to(roomName).emit('gameNotice', 'The game has been reset. New match!');
        }
    });

    // Clean up presence and seats on disconnect.
    safeOn(socket, 'disconnect', () => {
        const roomName = socket.currentRoom;
        if (!roomName) return;
        roomOnlineUsers.get(roomName)?.delete(socket.id);
        handleSeatLeave(roomName, socket);
        broadcastRoomUpdate(roomName);
        // Start the delete timer if that custom room is now empty.
        if (roomOnlineUsers.get(roomName).size === 0) scheduleEmptyRoomCleanup(roomName);
    });
});

}
