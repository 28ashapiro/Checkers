// DOM references for canvas, status, player list, sidebars, and controls.
const boardCanvas = document.getElementById("board");
const canvasContext = boardCanvas.getContext("2d");
const statusDisplayEl = document.getElementById("status");
const playerListEl = document.getElementById("player-list");
// Resign / draw / reset buttons and the accept-decline box for offers.
const gameActionsEl = document.getElementById("game-actions");
const resignBtnEl = document.getElementById("resign-btn");
const drawBtnEl = document.getElementById("draw-btn");
const resetBtnEl = document.getElementById("reset-btn");
const proposalBoxEl = document.getElementById("proposal-box");
const proposalTextEl = document.getElementById("proposal-text");
const proposalAcceptEl = document.getElementById("proposal-accept");
const proposalDeclineEl = document.getElementById("proposal-decline");
const matchListEl = document.getElementById("match-list");
const chatRoomNameEl = document.getElementById("chat-room-name");
const chatMessagesEl = document.getElementById("chat-messages");
const chatFormEl = document.getElementById("chat-form");
const chatInputEl = document.getElementById("chat-input");
// Create Match form and player name form.
const createMatchFormEl = document.getElementById("create-match-form");
const newMatchNameInputEl = document.getElementById("new-match-name");
const nameFormEl = document.getElementById("name-form");
const playerNameInputEl = document.getElementById("playerName");
// Chess-style clocks above and below the board.
const clockTopEl = document.getElementById("clock-top");
const clockBottomEl = document.getElementById("clock-bottom");

// Connect to the online Socket.IO server.
const socketServerUrl = window.SOCKET_SERVER_URL || window.location.origin;
const socket = io(socketServerUrl, { transports: ["websocket", "polling"] });

// Board constants and active room state.
const BOARD_SIZE = 8;
const SQUARE_SIZE = boardCanvas.width / BOARD_SIZE;
let activeRoomName = "general";

// Classic checkers palette.
const CHECKERS_COLORS = {
    lightSquare: "#f0d9b5",
    darkSquare: "#7b3f00",
    redFill: "#c82333",
    redRim: "#7f141e",
    redGroove: "#e05a67",
    blackFill: "#26262b",
    blackRim: "#0f0f12",
    blackGroove: "#484852",
    crownGold: "#ffd500",
    moveHint: "rgba(255, 213, 0, 0.35)",
    jumpHint: "rgba(220, 38, 38, 0.42)"
};

// Server-synced board and presence state.
let boardGrid = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(0));
let currentTurnPlayer = -1;
let requiredJumpOrigin = null;
let winnerName = null;
let seatedPlayers = { "-1": null, "1": null };
let onlineRoomUsers = [];
// False until both players have submitted names (set by the server).
let matchStarted = false;
// Clock state from the server: ms left per side, whether it's ticking, and when we received it.
let clocks = { "-1": 5 * 60 * 1000, "1": 5 * 60 * 1000 };
let clockRunning = false;
let clockSyncedAt = Date.now();
// Why the game ended ("time" = someone's clock ran out).
let winReason = null;
// Pending draw/reset offer: { type, from } or null.
let proposal = null;
// Set when a player left mid-game: { side, username }; abandonEndsAt is when they forfeit.
let abandon = null;
let abandonEndsAt = null;

// Local UI state.
let mySeatSide = 0;
let selectedSquare = null;
let legalMovesForSelected = [];
// Name that was actually submitted (starts from the session value).
let submittedName = window.INITIAL_USERNAME || "";

// Name sent to the server when joining a room. Only the submitted name counts,
// so typing in the box without pressing "Set Name & Ready" doesn't lock a seat.
function getPlayerDisplayName() {
    return submittedName.slice(0, 25);
}

// Keep Red (1) at the bottom; flip when seated as Black (-1).
function displayToBoardCoords(displayRow, displayCol) {
    if (mySeatSide === -1) {
        return { row: BOARD_SIZE - 1 - displayRow, col: BOARD_SIZE - 1 - displayCol };
    }
    return { row: displayRow, col: displayCol };
}

// Check ownership for a piece (-1 = Black, 1 = Red).
function isPieceOwnedByPlayer(pieceValue, playerSide = currentTurnPlayer) {
    return playerSide === 1 ? pieceValue > 0 : pieceValue < 0;
}

// Client-side move calculator used strictly for move/jump highlight hints.
function getMovesForPiece(originRow, originCol, jumpsOnly = false) {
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
                moveType: "jump",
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
                moveType: "move"
            });
        }
    }

    return captureJumps.length > 0 ? captureJumps : (jumpsOnly ? [] : normalSteps);
}

// Compute all legal moves for a player (mandatory captures).
function getAllLegalMoves(playerSide = currentTurnPlayer) {
    if (requiredJumpOrigin) {
        return getMovesForPiece(requiredJumpOrigin.row, requiredJumpOrigin.col, true);
    }
    const allJumps = [];
    const allSteps = [];
    for (let rowIndex = 0; rowIndex < BOARD_SIZE; rowIndex++) {
        for (let colIndex = 0; colIndex < BOARD_SIZE; colIndex++) {
            if (!isPieceOwnedByPlayer(boardGrid[rowIndex][colIndex], playerSide)) continue;
            for (const move of getMovesForPiece(rowIndex, colIndex, false)) {
                if (move.moveType === "jump") allJumps.push(move);
                else allSteps.push(move);
            }
        }
    }
    return allJumps.length > 0 ? allJumps : allSteps;
}

// Render online users directly under #status (textContent keeps names safe).
function renderPlayerList() {
    if (!playerListEl) return;

    const blackPlayerName = seatedPlayers["-1"] || "Waiting...";
    const redPlayerName = seatedPlayers["1"] || "Waiting...";
    const spectatorNames = onlineRoomUsers
        .filter((user) => user.username !== seatedPlayers["-1"] && user.username !== seatedPlayers["1"])
        .map((user) => user.username);
    const spectatorDisplay = spectatorNames.length ? spectatorNames.join(", ") : "None";

    const paragraph = document.createElement("p");
    const label = document.createElement("strong");
    label.textContent = `Online (${onlineRoomUsers.length}):`;
    paragraph.append(label, ` Black: ${blackPlayerName} | Red: ${redPlayerName} | Spectators: ${spectatorDisplay}`);
    playerListEl.replaceChildren(paragraph);
}

// Show text in the #status banner. textContent means player names can never inject HTML.
function setStatusText(text) {
    if (!statusDisplayEl) return;
    const heading = document.createElement("h2");
    heading.textContent = text;
    statusDisplayEl.replaceChildren(heading);
}

// Render seat, turn, jump-chain, win, and "waiting for names" state in #status.
function updateStatusBanner() {
    if (!statusDisplayEl) return;

    const mySeatLabel = mySeatSide === -1 ? "Black" : mySeatSide === 1 ? "Red" : "Spectator";

    // Game over: explain how it ended.
    if (winnerName) {
        let resultText;
        if (winReason === "draw") {
            resultText = "Draw agreed!";
        } else {
            const reasonText = { time: " on time", resign: " by resignation", abandon: " (opponent left)" }[winReason] || "";
            resultText = `${winnerName} wins${reasonText}!`;
        }
        setStatusText(`${resultText} (You: ${mySeatLabel})`);
        return;
    }

    // A player left mid-game: show the forfeit countdown.
    if (!matchStarted && abandon && abandonEndsAt) {
        const secondsLeft = Math.max(0, Math.ceil((abandonEndsAt - Date.now()) / 1000));
        const leftLabel = abandon.side === -1 ? "Black" : "Red";
        const stayLabel = abandon.side === -1 ? "Red" : "Black";
        setStatusText(`${abandon.username} (${leftLabel}) left! ${stayLabel} wins in ${secondsLeft}s unless they return.`);
        return;
    }

    // Pregame: show who we're still waiting for (2 players are required).
    if (!matchStarted) {
        const missing = [];
        if (!seatedPlayers["-1"]) missing.push("Black");
        if (!seatedPlayers["1"]) missing.push("Red");
        const readyCount = 2 - missing.length;
        setStatusText(missing.length
            ? `Waiting for ${missing.join(" & ")} to enter a name (${readyCount}/2 players ready) — You: ${mySeatLabel}`
            : `Starting... — You: ${mySeatLabel}`);
        return;
    }

    // Active game: whose turn it is and whether I can act.
    const turnLabel = currentTurnPlayer === -1 ? "Black" : "Red";
    const activePlayerName = seatedPlayers[String(currentTurnPlayer)] || `Waiting for ${turnLabel}...`;
    const yourTurnHint = mySeatSide === currentTurnPlayer ? " — Your turn!" : "";
    const jumpChainHint = requiredJumpOrigin && mySeatSide === currentTurnPlayer ? " (Continue jump!)" : "";

    setStatusText(`You: ${mySeatLabel} | Turn: ${activePlayerName} (${turnLabel})${yourTurnHint}${jumpChainHint}`);
}

// Draw a molded checker piece with rim, groove, and gold king ring.
function drawCheckerPiece(centerX, centerY, radius, pieceValue) {
    const isRed = pieceValue > 0;
    const isKing = Math.abs(pieceValue) === 2;

    canvasContext.beginPath();
    canvasContext.arc(centerX, centerY, radius, 0, Math.PI * 2);
    canvasContext.fillStyle = isRed ? CHECKERS_COLORS.redRim : CHECKERS_COLORS.blackRim;
    canvasContext.fill();

    canvasContext.beginPath();
    canvasContext.arc(centerX, centerY - radius * 0.06, radius * 0.86, 0, Math.PI * 2);
    canvasContext.fillStyle = isRed ? CHECKERS_COLORS.redFill : CHECKERS_COLORS.blackFill;
    canvasContext.fill();

    canvasContext.beginPath();
    canvasContext.arc(centerX, centerY - radius * 0.06, radius * 0.62, 0, Math.PI * 2);
    canvasContext.strokeStyle = isRed ? CHECKERS_COLORS.redGroove : CHECKERS_COLORS.blackGroove;
    canvasContext.lineWidth = Math.max(1.5, radius * 0.08);
    canvasContext.stroke();

    if (isKing) {
        canvasContext.beginPath();
        canvasContext.arc(centerX, centerY - radius * 0.06, radius * 0.32, 0, Math.PI * 2);
        canvasContext.strokeStyle = CHECKERS_COLORS.crownGold;
        canvasContext.lineWidth = Math.max(2, radius * 0.12);
        canvasContext.stroke();
    }
}

// Redraw the 8x8 board, legal move hints, selection outline, and pieces.
function drawBoard() {
    // Pieces that must capture this turn get a red outline.
    const captureSquares = getMustCaptureSquares();

    for (let displayRow = 0; displayRow < BOARD_SIZE; displayRow++) {
        for (let displayCol = 0; displayCol < BOARD_SIZE; displayCol++) {
            const { row, col } = displayToBoardCoords(displayRow, displayCol);
            const isDarkSquare = (row + col) % 2 === 1;

            canvasContext.fillStyle = isDarkSquare
                ? CHECKERS_COLORS.darkSquare
                : CHECKERS_COLORS.lightSquare;
            canvasContext.fillRect(displayCol * SQUARE_SIZE, displayRow * SQUARE_SIZE, SQUARE_SIZE, SQUARE_SIZE);

            const hintMove = legalMovesForSelected.find((move) => move.toRow === row && move.toCol === col);
            if (hintMove) {
                canvasContext.fillStyle = hintMove.moveType === "jump"
                    ? CHECKERS_COLORS.jumpHint
                    : CHECKERS_COLORS.moveHint;
                canvasContext.fillRect(displayCol * SQUARE_SIZE, displayRow * SQUARE_SIZE, SQUARE_SIZE, SQUARE_SIZE);
            }

            if (selectedSquare && selectedSquare.row === row && selectedSquare.col === col) {
                canvasContext.strokeStyle = CHECKERS_COLORS.crownGold;
                canvasContext.lineWidth = 4;
                canvasContext.strokeRect(
                    displayCol * SQUARE_SIZE + 2,
                    displayRow * SQUARE_SIZE + 2,
                    SQUARE_SIZE - 4,
                    SQUARE_SIZE - 4
                );
            }

            // Red outline = this piece must capture (the only pieces you can pick).
            if (captureSquares.some((square) => square.row === row && square.col === col)) {
                canvasContext.strokeStyle = "#ff3b3b";
                canvasContext.lineWidth = 3;
                canvasContext.strokeRect(
                    displayCol * SQUARE_SIZE + 5,
                    displayRow * SQUARE_SIZE + 5,
                    SQUARE_SIZE - 10,
                    SQUARE_SIZE - 10
                );
            }

            const pieceValue = boardGrid[row][col];
            if (pieceValue !== 0) {
                drawCheckerPiece(
                    displayCol * SQUARE_SIZE + SQUARE_SIZE / 2,
                    displayRow * SQUARE_SIZE + SQUARE_SIZE / 2,
                    SQUARE_SIZE * 0.4,
                    pieceValue
                );
            }
        }
    }
}

// Format milliseconds as m:ss (rounded up, like a chess clock).
function formatClock(ms) {
    const totalSeconds = Math.ceil(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

// Time left per side, counting down locally from the last server update.
function getDisplayClocks() {
    const shown = { ...clocks };
    if (clockRunning && !winnerName) {
        const side = String(currentTurnPlayer);
        shown[side] = Math.max(0, shown[side] - (Date.now() - clockSyncedAt));
    }
    return shown;
}

// Fill one clock box with the player's name and time.
function setClock(element, side, shown) {
    if (!element) return;
    const label = side === -1 ? "Black" : "Red";
    const name = seatedPlayers[String(side)] || label;
    element.textContent = `${name} (${label}) — ${formatClock(shown[String(side)])}`;
    // Highlight the running clock, and warn when under 30 seconds.
    element.classList.toggle("active", clockRunning && !winnerName && currentTurnPlayer === side);
    element.classList.toggle("low", shown[String(side)] <= 30000);
}

// Your side's clock is on the bottom (Red unless you're seated as Black).
function renderClocks() {
    const bottomSide = mySeatSide === -1 ? -1 : 1;
    const shown = getDisplayClocks();
    setClock(clockBottomEl, bottomSide, shown);
    setClock(clockTopEl, -bottomSide, shown);
}

// Tick the display four times a second.
setInterval(() => {
    renderClocks();
    // Keep the "player left" countdown ticking in the banner.
    if (abandonEndsAt && !winnerName) updateStatusBanner();
}, 250);

// Small pop-up over the board that explains why a click did nothing.
const hintEl = document.createElement("p");
hintEl.className = "move-hint";
const boardWrapEl = document.querySelector(".board-wrap");
if (boardWrapEl) boardWrapEl.appendChild(hintEl);
else statusDisplayEl?.after(hintEl);
let hintTimer = null;

// Show a hint for 3 seconds.
function showHint(text) {
    hintEl.textContent = text;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(clearHint, 3000);
}

// Remove the hint right away.
function clearHint() {
    clearTimeout(hintTimer);
    hintEl.textContent = "";
}

// Hide the name form once both players have submitted their names (matchStarted is true
// only then), and keep it hidden through the end of the game and resets.
// It comes back if a player leaves (the match is no longer started) or when spectating.
function updateNameFormVisibility() {
    if (!nameFormEl) return;
    nameFormEl.hidden = matchStarted && mySeatSide !== 0;
}

// Squares of my pieces that must capture this turn (empty if no capture is forced).
function getMustCaptureSquares() {
    const isMyActiveTurn = matchStarted && !winnerName && mySeatSide !== 0 && mySeatSide === currentTurnPlayer;
    // Mid-chain the piece is already locked in, so no extra outline is needed.
    if (!isMyActiveTurn || requiredJumpOrigin) return [];

    // getAllLegalMoves returns only jumps when any jump exists.
    const legal = getAllLegalMoves(mySeatSide);
    if (!legal.some((move) => move.moveType === "jump")) return [];

    // One entry per piece (a piece can have several jumps).
    const seen = new Set();
    return legal
        .filter((move) => {
            const key = `${move.fromRow},${move.fromCol}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .map((move) => ({ row: move.fromRow, col: move.fromCol }));
}

// Show the right buttons: only seated players in a started match see them.
// Resign and Draw disappear once the game is over, and Reset becomes "Rematch".
function updateActionButtons() {
    if (!gameActionsEl || !proposalBoxEl) return;

    const isPlayer = matchStarted && mySeatSide !== 0;
    gameActionsEl.hidden = !isPlayer;
    if (!isPlayer) {
        proposalBoxEl.hidden = true;
        return;
    }

    const gameOver = Boolean(winnerName);
    resignBtnEl.hidden = gameOver;
    drawBtnEl.hidden = gameOver;
    resetBtnEl.textContent = gameOver ? "Rematch" : "Propose Reset";

    // Only one offer can be pending at a time.
    drawBtnEl.disabled = Boolean(proposal);
    resetBtnEl.disabled = Boolean(proposal);

    if (!proposal) {
        proposalBoxEl.hidden = true;
        return;
    }

    // The proposer waits; the opponent gets Accept / Decline buttons.
    const label = proposal.type === "draw" ? "a draw" : (gameOver ? "a rematch" : "a reset");
    const isMyProposal = proposal.from === mySeatSide;
    proposalTextEl.textContent = isMyProposal
        ? `Waiting for your opponent to answer your offer of ${label}...`
        : `Your opponent proposes ${label}.`;
    proposalAcceptEl.hidden = isMyProposal;
    proposalDeclineEl.hidden = isMyProposal;
    proposalBoxEl.hidden = false;
}

// Resign asks for confirmation first, since it ends the game.
resignBtnEl?.addEventListener("click", () => {
    if (window.confirm("Resign this game? Your opponent will win.")) {
        socket.emit("resign");
    }
});

// Draw and reset are proposals the opponent must accept.
drawBtnEl?.addEventListener("click", () => socket.emit("proposeAction", "draw"));
resetBtnEl?.addEventListener("click", () => socket.emit("proposeAction", "reset"));

// Opponent's answer to a proposal.
proposalAcceptEl?.addEventListener("click", () => socket.emit("respondProposal", true));
proposalDeclineEl?.addEventListener("click", () => socket.emit("respondProposal", false));

// Create Match: ask the server to make a new room, then auto-join it (see "matchCreated").
createMatchFormEl?.addEventListener("submit", (event) => {
    event.preventDefault();
    const roomName = newMatchNameInputEl?.value?.trim();
    if (!roomName) return;
    socket.emit("createMatch", roomName);
    newMatchNameInputEl.value = "";
});

// Server confirmed the new room: switch to it.
socket.on("matchCreated", ({ roomName }) => {
    joinMatch(roomName);
});

// Set Name & Ready: send the name over Socket.IO and save it in the session
// (via fetch) so the page doesn't reload and drop the seat.
nameFormEl?.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = playerNameInputEl?.value?.trim();
    if (!name) return;

    submittedName = name.slice(0, 25);
    window.INITIAL_USERNAME = submittedName;
    socket.emit("setPlayerName", submittedName);
    fetch("/", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ playerName: submittedName })
    }).catch(() => { });
});

// Switch to another room: reset the chat and ask the server to join it.
function joinMatch(roomName) {
    activeRoomName = roomName;
    if (chatRoomNameEl) chatRoomNameEl.textContent = activeRoomName;
    if (chatMessagesEl) chatMessagesEl.innerHTML = "";
    socket.emit("joinRoom", {
        roomName: activeRoomName,
        username: getPlayerDisplayName()
    });
}

// Canvas click handler: select own piece or emit chosen move to server.
// Moves are locked until the match has started (both players named).
boardCanvas.addEventListener("click", (event) => {
    // Tell the player why a click does nothing.
    if (winnerName) return;
    if (!matchStarted) {
        showHint("The match hasn't started: both players must submit a name.");
        return;
    }
    if (mySeatSide === 0) {
        showHint("You're spectating. Join a match with an open seat to play.");
        return;
    }
    if (mySeatSide !== currentTurnPlayer) {
        showHint("It's not your turn.");
        return;
    }

    // Convert the click from on-screen (CSS) pixels to canvas pixels.
    // The canvas can be displayed smaller than its 575px size and has a 5px border,
    // so subtract the border and scale by (canvas size / displayed size).
    const canvasBounds = boardCanvas.getBoundingClientRect();
    const scaleX = boardCanvas.width / boardCanvas.clientWidth;
    const scaleY = boardCanvas.height / boardCanvas.clientHeight;
    const canvasX = (event.clientX - canvasBounds.left - boardCanvas.clientLeft) * scaleX;
    const canvasY = (event.clientY - canvasBounds.top - boardCanvas.clientTop) * scaleY;
    const displayCol = Math.floor(canvasX / SQUARE_SIZE);
    const displayRow = Math.floor(canvasY / SQUARE_SIZE);
    // Ignore clicks outside the 8x8 grid.
    if (displayRow < 0 || displayRow >= BOARD_SIZE || displayCol < 0 || displayCol >= BOARD_SIZE) return;
    const { row, col } = displayToBoardCoords(displayRow, displayCol);

    if (selectedSquare) {
        const chosenMove = legalMovesForSelected.find((move) => move.toRow === row && move.toCol === col);
        if (chosenMove) {
            socket.emit("checkersMove", chosenMove);
            return;
        }
    }

    if (requiredJumpOrigin) {
        showHint("You must keep jumping with the highlighted piece.");
        selectedSquare = requiredJumpOrigin;
        legalMovesForSelected = getMovesForPiece(requiredJumpOrigin.row, requiredJumpOrigin.col, true);
        drawBoard();
        return;
    }

    const clickedPiece = boardGrid[row][col];
    if (isPieceOwnedByPlayer(clickedPiece, mySeatSide)) {
        const allLegal = getAllLegalMoves(mySeatSide);
        const movesForClickedPiece = allLegal.filter((move) => move.fromRow === row && move.fromCol === col);
        selectedSquare = movesForClickedPiece.length > 0 ? { row, col } : null;
        legalMovesForSelected = movesForClickedPiece;
        if (movesForClickedPiece.length === 0) {
            // Explain whether a forced capture or a blocked piece is the reason.
            showHint(getMustCaptureSquares().length > 0
                ? "You must capture! Only pieces outlined in red can move."
                : "That piece has no legal moves.");
        } else {
            clearHint();
        }
    } else {
        selectedSquare = null;
        legalMovesForSelected = [];
    }
    drawBoard();
});

// Send chat message from right sidebar.
chatFormEl?.addEventListener("submit", (event) => {
    event.preventDefault();
    const messageText = chatInputEl.value.trim();
    if (!messageText) return;
    socket.emit("chatMessage", messageText);
    chatInputEl.value = "";
});

// Socket.IO connection lifecycle and room synchronization.
socket.on("connect", () => {
    socket.emit("joinRoom", {
        roomName: activeRoomName,
        username: getPlayerDisplayName()
    });
    renderPlayerList();
});

socket.on("disconnect", () => {
    if (playerListEl) {
        playerListEl.innerHTML = `<p><strong>Offline</strong> — reconnecting to server...</p>`;
    }
});

socket.on("seatAssigned", ({ seatSide }) => {
    mySeatSide = seatSide;
    selectedSquare = null;
    legalMovesForSelected = [];
    updateStatusBanner();
    updateNameFormVisibility();
    updateActionButtons();
    drawBoard();
});

socket.on("roomUserList", (users) => {
    onlineRoomUsers = Array.isArray(users) ? users : [];
    renderPlayerList();
});

// Rebuild the left-side match list (default + custom rooms).
socket.on("matchListUpdate", (matches) => {
    if (!matchListEl) return;
    matchListEl.innerHTML = "";

    matches.forEach((match) => {
        const isCurrent = match.roomName === activeRoomName;
        const card = document.createElement("div");
        card.className = `match-card${isCurrent ? " active" : ""}`;

        const statusText = match.winnerName === "Draw"
            ? "Draw"
            : match.winnerName
                ? `Winner: ${match.winnerName}`
                : `Online: ${match.onlineCount}`;

        // Built with textContent so names can't inject HTML.
        const titleLine = document.createElement("div");
        const roomLabel = document.createElement("strong");
        roomLabel.textContent = `#${match.roomName}`;
        titleLine.append(roomLabel, ` (${statusText})`);
        const blackLine = document.createElement("div");
        blackLine.textContent = `Black: ${match.blackPlayer || "Open"}`;
        const redLine = document.createElement("div");
        redLine.textContent = `Red: ${match.redPlayer || "Open"}`;
        card.append(titleLine, blackLine, redLine);

        const joinBtn = document.createElement("button");
        joinBtn.textContent = isCurrent ? "Joined" : "Join Match";
        joinBtn.disabled = isCurrent;
        joinBtn.addEventListener("click", () => joinMatch(match.roomName));

        card.appendChild(joinBtn);
        matchListEl.appendChild(card);
    });
});

// Sync the full game snapshot from the server.
socket.on("gameState", (snapshot) => {
    boardGrid = snapshot.board;
    currentTurnPlayer = snapshot.currentTurnPlayer;
    requiredJumpOrigin = snapshot.requiredJumpOrigin;
    winnerName = snapshot.winnerName;
    seatedPlayers = snapshot.seatedPlayers;
    matchStarted = Boolean(snapshot.matchStarted);
    // A new game state makes any old hint stale (for example after a move).
    clearHint();
    updateNameFormVisibility();
    winReason = snapshot.winReason || null;
    // Remember when this clock data arrived so we can count down locally.
    clocks = snapshot.clocks || clocks;
    clockRunning = Boolean(snapshot.clockRunning);
    clockSyncedAt = Date.now();
    // Pending offer and forfeit countdown (counted down locally from now).
    proposal = snapshot.proposal || null;
    abandon = snapshot.abandon || null;
    abandonEndsAt = abandon ? Date.now() + abandon.remainingMs : null;
    updateActionButtons();

    // Only show jump-chain selection when the match is running and it's my turn.
    if (matchStarted && requiredJumpOrigin && mySeatSide === currentTurnPlayer) {
        selectedSquare = requiredJumpOrigin;
        legalMovesForSelected = getMovesForPiece(requiredJumpOrigin.row, requiredJumpOrigin.col, true);
    } else {
        selectedSquare = null;
        legalMovesForSelected = [];
    }

    updateStatusBanner();
    renderPlayerList();
    renderClocks();
    drawBoard();
});

// Append a chat message to the right sidebar.
socket.on("newChatMessage", ({ username, message, time }) => {
    if (!chatMessagesEl) return;

    const line = document.createElement("div");
    line.className = "chat-msg";

    const author = document.createElement("strong");
    author.textContent = `${username}:`;

    // Small date and time on the right of the name.
    const stamp = document.createElement("small");
    stamp.textContent = `${new Date(time).toLocaleString([], { dateStyle: "short", timeStyle: "short" })} :`;

    const head = document.createElement("div");
    head.className = "chat-head";
    head.append(author, stamp);

    const body = document.createElement("span");
    body.textContent = message;

    line.appendChild(head);
    line.appendChild(body);
    chatMessagesEl.appendChild(line);
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
});

// The server rejected an action: tell the player why.
socket.on("gameError", (errorMessage) => {
    console.warn("Server:", errorMessage);
    showHint(String(errorMessage));
});

// Notices from the server, such as "X declined the draw offer."
socket.on("gameNotice", (noticeText) => {
    showHint(String(noticeText));
});

drawBoard();
