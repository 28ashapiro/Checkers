# Checkers! — Multiplayer Browser Game

An online, two-player checkers game built with **HTML Canvas, JavaScript, and PeerJS**, hosted on **GitHub Pages**.
The first player to open the site is the **host**. The host's browser runs the game server: other browsers *request*
moves, and the host validates them, updates the official game state, and sends the result to everyone in the match.

## Game Objective

Capture all of your opponent's pieces, or leave them with no legal move. You also win if your opponent runs out of time.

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
2. Send your opponent the **invite link** shown on the page, and keep your tab open.
3. Each player types a name and presses **Set Name & Ready**.
4. Click one of your pieces, then click a highlighted square.
5. Use the left panel to **Create** or **Join** a match, and the right panel to chat.

To test on your own, open the invite link in a second window placed beside the first.

## Project Files

| File | Purpose |
| --- | --- |
| `index.html` | The page layout |
| `style.css` | Appearance |
| `game.js` | Board drawing, clicks, and screen updates |
| `server.js` | Game rules and match state (runs in the host's browser) |
| `net.js` | Connects the browsers using PeerJS |

No installation or build step is needed. Publish the files with GitHub Pages from the `main` branch, `/ (root)`.

## Game Phases

```mermaid
stateDiagram-v2
    [*] --> Waiting: match created
    Waiting --> Playing: both seats filled and named
    Playing --> Playing: valid move
    Playing --> Waiting: a player leaves (board and clocks are kept)
    Playing --> GameOver: no legal moves or time runs out
```

## Messages

| Message | Direction | Purpose |
| --- | --- | --- |
| `joinRoom` / `seatAssigned` | Player → host / host → player | Join a match and get a seat |
| `createMatch` / `matchCreated` | Player → host / host → player | Create a match |
| `setPlayerName` | Player → host | Submit a name and become ready |
| `checkersMove` | Player → host | Request one move |
| `gameState` | Host → players | The complete official game state |
| `roomUserList` / `matchListUpdate` | Host → players | Who is online, and the list of matches |
| `chatMessage` / `newChatMessage` | Player → host / host → players | Match chat |
| `gameError` | Host → one player | Explain why an action was rejected |

## Leaving and Disconnecting

- If a seated player leaves, their seat opens and the match pauses. Someone can take the seat by joining the match.
- Empty custom matches are deleted after 60 seconds. The `general` match is permanent.
- If the host closes or refreshes the tab, the whole session ends and a new invite link is needed.

## Known Limitations

- There is no resign, draw, or rematch button. After a game ends, create a new match to play again.
- Matches and chat are kept only in the host's browser.
- The host could alter the game using browser tools.
- Connecting depends on PeerJS's free service, and some school or work networks block it.
- No draw-by-repetition or 40-move rule, and no time increment.
