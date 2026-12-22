# Checkers! — Multiplayer Browser Game

An online, two-player checkers game built with **HTML Canvas, JavaScript, and PeerJS**, hosted on **GitHub Pages**.
The first player to open the site is the **host**. The host's browser runs the game server: other browsers *request*
moves, and the host validates them, updates the official game state, and sends the result to everyone in the match.

## Game Objective

Capture all of your opponent's pieces, or leave them with no legal move. You also win if your opponent runs out of time, resigns, or leaves and does not return.

## Rules

- 8×8 American checkers. **Black moves first.** Red sits at the bottom of the board (Black sees it flipped).
- Pieces move diagonally forward one square onto an empty dark square.
- **Captures are mandatory.** Pieces that must capture are outlined in red.
- **Multi-jumps:** if the same piece can jump again after a capture, it must keep jumping.
- A piece reaching the far row becomes a **king** (gold ring) and can move and jump in all four diagonal directions. Crowning ends the turn.
- **Clock:** each player has 5 minutes, which runs only on their turn.

## Players

- Two players per match (Black and Red). Extra people become **spectators** who can watch and chat.
- The match starts once both seats are filled and both players have submitted a name.
- **Type:** turn-based.

## How to Play

1. Open `https://YOUR-USERNAME.github.io/Checkers/`. You are now the host.
2. Give your opponent the **game code** shown on the page, and keep your tab open. They type it under **ENTER CODE HERE** and press **Join Game**.
3. Each player types a name and presses **Set Name & Ready**.
4. Click one of your pieces, then click a highlighted square.
5. Seated players can **Resign**, **Offer Draw**, or **Propose Reset / Rematch**. Draws and resets need the opponent to accept.
6. The left panel shows your record and match history, saved in your browser. **New Match** starts a new game code.

To test on your own, join your code from a private window placed beside the first.

## Project Files

| File | Purpose |
| --- | --- |
| `index.html` | The page layout |
| `style.css` | Appearance |
| `game.js` | Board drawing, clicks, and screen updates |
| `server.js` | Game rules and match state (runs in the host's browser) |
| `history.js` | Record, match history, and joining by code |
| `net.js` | Connects the browsers using PeerJS |

No installation or build step is needed. Publish the files with GitHub Pages from the `main` branch, `/ (root)`.

## Game Phases

```mermaid
stateDiagram-v2
    [*] --> Waiting: match created
    Waiting --> Playing: both seats filled and named
    Playing --> Playing: valid move
    Playing --> Paused: a player leaves (60 s countdown)
    Paused --> Playing: that player returns with the same name
    Paused --> GameOver: countdown ends
    Playing --> GameOver: no legal moves, time out, resign, or draw
    GameOver --> Playing: rematch accepted
    Playing --> Playing: mid-game reset accepted
```

## Messages

| Message | Direction | Purpose |
| --- | --- | --- |
| `joinRoom` / `seatAssigned` | Player → host / host → player | Join a match and get a seat |
| `createMatch` / `matchCreated` | Player → host / host → player | Create a match |
| `setPlayerName` | Player → host | Submit a name and become ready |
| `checkersMove` | Player → host | Request one move |
| `resign`, `proposeAction`, `respondProposal` | Player → host | Resign, offer a draw or reset, answer |
| `gameNotice` | Host → players | Announce declined offers and resets |
| `gameState` | Host → players | The complete official game state |
| `roomUserList` / `matchListUpdate` | Host → players | Who is online, and the list of matches |
| `chatMessage` / `newChatMessage` | Player → host / host → players | Match chat |
| `gameError` | Host → one player | Explain why an action was rejected |

## Leaving and Disconnecting

- If a player leaves mid-game, their seat is held for 60 seconds. Returning with the same name resumes the match; otherwise the other player wins.
- If both players leave, the match starts fresh.
- Match history is never deleted automatically. Clearing browser data removes it.
- If the host closes or refreshes the tab, the whole session ends and a new code is needed.

## Known Limitations

- A held seat is reclaimed by name, so someone else using that name could take it.
- Matches and chat are kept only in the host's browser.
- The host could alter the game using browser tools.
- Connecting depends on PeerJS's free service, and some school or work networks block it.
- No draw-by-repetition or 40-move rule, and no time increment.
