# Reflection — DRAFT (rewrite in your own words before submitting)

Questions 1–3 are about how the code works, so they are drafted below from the project. Question 4 is about
**your** experience building and testing it, so it is left for you. Read each answer, check it against the code,
and put it in your own words.

## 1. The path of one player action (a move)

1. **Browser input:** The player clicks a piece, then a highlighted square. `public/game.js` first checks only things that make the interface friendlier (match started, my turn). It never changes the board itself.
2. **Socket.IO event:** The browser emits `checkersMove` with `{ fromRow, fromCol, toRow, toCol, moveType }`.
3. **Server validation:** In `app.js` the handler checks that the data is an object, the match has started, the game isn't over, the socket holds a seat, and it is that seat's turn. It then builds the list of legal moves itself (including mandatory captures and forced multi-jumps) and only accepts a move that matches one of them. Anything else returns `gameError` and changes nothing.
4. **State update:** The server moves the piece, removes any captured piece, crowns kings, handles a multi-jump, stops the mover's clock, switches the turn, and checks whether the next player has any legal moves.
5. **Broadcast:** `broadcastRoomUpdate` sends the complete `gameState` to everyone in the room (and updates the match list).
6. **Client display:** `game.js` receives `gameState`, replaces its local copy, and redraws the board, banner, clocks and buttons. The browser only shows the result after the server confirmed it.

## 2. What is authoritative on the server, and what would go wrong otherwise?

The server owns the board, whose turn it is, any required jump, the clocks, the seats and who is ready, the winner and reason, pending draw/reset offers, and the forfeit countdown.

If each browser kept its own version: players could move out of turn, make illegal moves, or declare themselves the winner; the two boards would drift apart so each player saw a different game; clocks would disagree and could be edited; and refreshing a page would lose the match. With one official state, a browser can only ask, and every client always shows the same thing.

## 3. How the project starts, ends, resets, and handles a disconnect

- **Starts:** The server sets `matchStarted` only when both the Black and Red seats are filled by players who submitted a valid name. Until then moves are rejected and the clocks do not run.
- **Ends:** The server ends the game when the player to move has no legal moves, a clock reaches zero, a player resigns, both players accept a draw, or a player who left doesn't return in time. It stores the winner and reason, stops accepting moves, and broadcasts the result.
- **Resets:** Either player can propose a reset (Rematch after the game ends) and the opponent must accept. The server builds a fresh game state with the same seated players, then announces the reset.
- **Disconnect:** If a player leaves during a live game, the server frees their socket, pauses the clocks, holds the seat for 60 seconds, and counts down for the other player. If the same name returns, the match resumes; otherwise the remaining player wins. If both leave, the match resets to a fresh game, so it never stays stuck.

## 4. Most difficult synchronization or validation problem (YOUR answer)

Write about a real problem you ran into. Ideas to prompt your memory (use only what really happened to you):
the board looking wrong or clicks landing on the wrong square, the forced-capture rule feeling like a bug, what
should happen when someone leaves mid-game, or keeping clocks and offers synchronized. Then describe how you
tested the fix — for example with two browser windows and the tests in `multiplayer-tests.txt`.
