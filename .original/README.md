# Checkers! — Multiplayer Browser Game

An online, two-player checkers game built with **Node.js, Express, EJS, Socket.IO, and HTML Canvas**.
The server is the single source of truth: browsers only *request* moves, and the server validates them,
updates the official game state, and broadcasts the result to everyone in the match.

## Game Objective

Capture all of your opponent's pieces, or leave them with no legal move. You can also win if your opponent
runs out of time, resigns, or leaves the match and does not return.

## Rules

- Standard 8×8 American checkers. **Black moves first.** Red sits at the bottom of the board (Black sees the board flipped so their pieces are at the bottom).
- Pieces move diagonally forward one square onto an empty dark square.
- **Captures are mandatory.** If any of your pieces can jump, you must jump. Only pieces that can jump can be selected.
- **Multi-jumps:** if the same piece can jump again after a capture, you must keep jumping with it.
- A piece reaching the far row becomes a **king** (shown with a gold ring) and can move and jump in all four diagonal directions. Crowning ends the turn.
- **Chess-style clock:** each player has 5 minutes. Only the player whose turn it is has a running clock.
- You lose if it is your turn and you have no pieces or no legal moves.

## Players

- **Minimum:** 2 players. **Maximum:** 2 players per match (Black and Red).
- Extra people who join a full match become **spectators** (they can watch and chat, but cannot move).
- Players are identified by their **socket ID** on the server, never by anything the browser claims.
- Players are active once they have **submitted a name** and both seats are filled.

## Game Type

**Turn-based** (Black and Red alternate; clocks add time pressure).

## Installation

```bash
npm install
```

## Startup

```bash
npm start
```

Then open <http://localhost:3000>. To test, open the game in **two different browsers** (or a normal window plus an
incognito window) so each player has a separate session. Optional settings go in a `.env` file (see `.env.example`):
`PORT` and `SESSION_SECRET`.

## Controls

1. Type a **player name** and press **Set Name & Ready**. The match starts when both seats have a named player.
2. Click one of your pieces (selectable pieces are outlined in red when you must capture), then click a highlighted square.
3. **Create** a new match with the box in the left panel, or **Join Match** on an existing one.
4. **Resign**, **Offer Draw**, and **Propose Reset / Rematch** appear for seated players once the match has started. Draw and reset need the opponent to accept.
5. Use the chat panel on the right to talk to everyone in the same match.

## Server State (kept in memory)

For every match (room) the server stores: the 8×8 board, whose turn it is, the piece that must continue a jump (if any),
the winner and the reason, whether the match has started, both seats (`socketId`, `username`, `ready`), both clocks and when the
running clock started, any pending draw/reset proposal, and the forfeit countdown if a player left. It also stores the online
users in each room.

## Game Phases

```mermaid
stateDiagram-v2
    [*] --> Waiting: room created / player joins
    Waiting --> Playing: both seats filled and named (server sets matchStarted)
    Playing --> Playing: valid move (turn changes, clock switches)
    Playing --> Paused: a player leaves (60 s forfeit countdown)
    Paused --> Playing: that player returns with the same name
    Paused --> GameOver: countdown ends, remaining player wins
    Playing --> GameOver: no legal moves / time out / resign / draw agreed
    GameOver --> Playing: both players accept Rematch (reset)
    Playing --> Playing: both players accept a mid-game reset
    GameOver --> Waiting: a player leaves
```

## Socket.IO Event Summary

Full details are in `multiplayer-events.txt`.

| Event | Direction | Purpose |
| --- | --- | --- |
| `joinRoom` | Client → server | Join or switch to a match and get a seat |
| `seatAssigned` | Server → client | Tell the browser if it is Black, Red, or a spectator |
| `createMatch` / `matchCreated` | Client → server / server → client | Create a new match room |
| `setPlayerName` | Client → server | Submit a name and become ready |
| `checkersMove` | Client → server | Request one move |
| `gameState` | Server → clients | The complete official game state |
| `roomUserList` / `matchListUpdate` | Server → clients | Who is online, and the list of matches |
| `resign`, `proposeAction`, `respondProposal` | Client → server | Resign, offer a draw/reset, answer an offer |
| `chatMessage` / `newChatMessage` | Client → server / server → clients | Match chat |
| `gameError` | Server → one client | Explain why an action was rejected |
| `gameNotice` | Server → clients | Short announcements (declined offers, resets) |

The server always sends the **complete current state** (`gameState`) after any accepted change.

## Rules for Game Over, Reset, and Disconnects

- **Game over:** the server ends the game when the player to move has no legal moves, a clock reaches zero, a player resigns, both players agree to a draw, or a departed player does not return in time. It stores the winner and reason, stops accepting moves, and every client shows the same result.
- **Reset:** either player can propose a reset (**Rematch** after a game ends). The opponent must accept. A reset restores the board, turn, clocks, winner and proposals while keeping the same seated players. If the opponent declines, the game continues.
- **Disconnect:** closing the tab, refreshing, or losing the connection mid-game pauses the match and holds the seat for **60 seconds**. If the same name returns in time, the match resumes. Otherwise the remaining player wins ("opponent left"). If both players leave, the match resets to a fresh game. Empty custom matches are deleted after 60 seconds; the `general` match is permanent.

## Planning Notes

- **What is the game?** Checkers. **Players required:** 2. **Type:** turn-based.
- **Client input:** `checkersMove { fromRow, fromCol, toRow, toCol }`, plus name, resign, draw/reset offers and answers.
- **Rejected actions:** moving before the match starts, moving after game over, moving as a spectator, moving out of turn, illegal or malformed moves, and bad names or offers. Rejections leave the game unchanged and return `gameError`.
- **Start:** the server sets `matchStarted` only when both seats hold players with valid submitted names.

## Known Limitations

- No accounts: a seat held after a disconnect is reclaimed by **name**, so another person typing the same name during the 60 seconds could take it.
- All state (matches, sessions) is in memory and is lost when the server restarts.
- No draw-by-repetition or 40-move rule, and no time increment per move.
- Designed for a single server instance.
