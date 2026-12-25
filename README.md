# Contact

A word game for three or more people, played in the browser on phones or computers. One of you has a secret word. The rest of you have to think alike to get it.

## Run it on your computer

1. Install [Node.js](https://nodejs.org), version 18 or newer.
2. Open a terminal in this folder and run:

   ```
   npm install
   npm start
   ```

3. Open one of these:

   | To… | Go to |
   | --- | --- |
   | Try it by yourself | `http://localhost:3000/test`, which shows three players on one screen. Set the countdown to 15 in the lobby so you have time to type for everyone |
   | Play on this computer | `http://localhost:3000` |
   | Play on phones on the same Wi-Fi | The address printed in the terminal, or scan the QR code in the lobby |

The terminal shows the exact addresses. If port 3000 is busy, the game picks the next free one. Press Ctrl+C to stop.

If something doesn't work:

- **Phones can't connect.** Your computer may ask whether Node.js can accept connections. Say yes, and check that the phone is on the same Wi-Fi.
- **Windows won't run `npm`.** Use Command Prompt instead of PowerShell.
- **Voice clues don't work on phones.** Browsers only allow the microphone on secure (https) addresses. It works on the computer running the game, and on phones with either option below.

## Play with friends in other places, without hosting

[Cloudflare Quick Tunnels](https://try.cloudflare.com) give your computer a temporary https address. No account is needed.

1. Install `cloudflared` from that page.
2. Leave the game running, and in a second terminal run:

   ```
   cloudflared tunnel --url http://localhost:3000
   ```

3. Open the `https://….trycloudflare.com` address it prints on every device, **including your own**, so the invite links are right.

The address stops working when you close the terminal.

## Put it online for good

Any host that can run Node.js or Docker and supports WebSockets will do. For example, on [Render](https://render.com):

1. Put this folder in a GitHub repository.
2. In Render, choose **New > Web Service** and give it the repository's address.
3. Render finds the `Dockerfile` and fills in the rest. Pick a plan and deploy.

Render's free plan goes to sleep after 15 minutes with nobody connected, and takes about a minute to wake up. It stays awake while people are playing.

### Updating it

1. In the GitHub repository, choose **Add file > Upload files**. Drag in everything from inside this folder (not the folder itself), then press **Commit changes**. Files with the same name are replaced.
2. In Render, open the service and choose **Manual Deploy > Deploy latest commit**.

Do it when nobody is playing, because it ends any game in progress.

Two things to know wherever you host it:

- Games are kept in memory, so restarting or redeploying the server ends any game in progress.
- Run a single copy of the server. Two copies wouldn't know about each other's games.

The server listens on the port in the `PORT` environment variable, or 3000 if there isn't one. `/healthz` answers "ok" for health checks.

## The rules, as built

1. Someone offers to be Wordmaster, or one is picked at random. They choose a key word, which has to be a single word from the dictionary: no names, no phrases, nothing made up. Everyone sees its first letter, but not its length.
2. Anyone else can think of a word that starts with the revealed letters, and type or record a clue for it. Names are fine here.
3. If you know what someone means, press **Contact**. Everyone sees that clue for 2 seconds, then a 5-second countdown runs.
4. The whole time, the clue-giver has to type their word and you have to type yours. Any other guesser can type one too. When time runs out, whatever is in your box is sent.
5. If the clue-giver's word matches anyone else's, the next letter is revealed. Every new clue has to start with all the letters so far.
6. The Wordmaster can block words at any time by filling in "Not ____". Everyone sees "Not SNAKE, not SNORE". A blocked word is out for the round. If it's the word the clue-giver typed, the contact is over.
7. The clue-giver can't see what's being blocked during their contact until they lock in their word, and can't change it afterwards.
8. If the words don't match, or someone runs out of time, the clue is out and every word that was typed is shown. None of them is blocked automatically. The Wordmaster gets them as buttons: tap one to fill in the blank, then press **Block**.
9. The key word can't be blocked. If a word from a failed contact never gets blocked, that's a hint: send a new clue for it.
10. Contact on the key word wins the round. Whoever gave that clue is the next Wordmaster.
11. A match is one round for each player. Points add up, and the final rankings come after the last round.

### Points

| What you did | Points |
| --- | --- |
| Your clue gets through | 25 |
| You match a clue that gets through | 15 |
| Your clue cracks the key word | 50 |
| You match the key word clue | 40 |
| As Wordmaster, you name the clue-giver's word during a contact, or they never give one | 10 |
| As Wordmaster, you block any other dictionary word, during a contact or not | 1 |
| You press Contact and then type nothing | −5 |

- **Only dictionary words earn the 1 point.** Names, phrases and made-up words can still be blocked, for nothing. The 10 for naming the clue-giver's word is paid whatever kind of word it is.
- **A silent clue-giver.** If they never give a word, nobody can say whether a block was right, so the Wordmaster gets the 10. It replaces the 1 point for one of the blocks in that contact, if there were any.
- **The −5 is only for silence.** It doesn't apply if you typed something that didn't count, if the Wordmaster ended the contact first, or if you lost your connection.
- **Voting to end.** Between rounds, and while the next key word is being chosen, anyone can vote to stop. Once more than half have, the rankings come up straight away.
- **Joining or leaving mid-match** adds or removes a round. New players start on 0.

### The finer points

Where the rules left room, the game does this:

- **Out of time while typing.** Whatever is in your box at zero is sent just as it is, even if the game is asking "did you mean…?". Nothing is swapped for a suggestion. A typo still matches if the other person's word is one the game would have suggested for it. The same goes for a half-typed block.
- **Slow connections.** The server keeps up with what you're typing during a countdown, and each phone gets its full time. The result waits up to 2 seconds for the last letters.
- **Dictionary words.** Unusual ones count, but the game asks first if yours looks like a typo of a common word. Common hyphenated words, such as T-shirt and yo-yo, count as one word.
- **Misspelling the key word** doesn't get round the rule that it can't be blocked.
- **A new letter clears waiting clues,** because most won't fit. If yours still does, one tap sends it again.
- **Your guess gets blocked mid-countdown.** You can type another one.
- **Voice clues** play for everyone when they're picked, and the countdown waits until the recording has played once.
- **Plurals and US/UK spellings** count as the same word, for matching and for blocking.
- **Every letter is revealed.** Nobody is told. The round goes on until someone makes contact on the word itself. A contact on some other word at that point also ends the round.
- **Giving up.** If more than half the guessers vote to give up, the word is shown and the Wordmaster stays on.
- **Limits.** Each player can have three waiting clues at once. Voice clues can be 15 seconds long.

## Change things

| What | Where |
| --- | --- |
| What everything scores | `POINTS` at the top of `server/room.js` |
| Reading time, countdown choices, limits, number of players | `RULES`, just below it |
| Names, slang and in-jokes the game should recognise, and which of them count as dictionary words | `server/extra-words.txt` |
| Ideas offered to the Wordmaster | `server/ideas.js` |
| Colours and fonts | The top of `public/style.css` |

Restart the server after changing anything in `server`. While you're working on it, `npm run dev` restarts it for you.

## How it fits together

The server is plain Node.js with one dependency, `ws`, for live connections. The page is plain JavaScript with [Preact](https://preactjs.com). There is no build step: what's in `public` is what the browser gets.

- `server/room.js` is the rules, with no networking in it. It also decides what each player is allowed to see, so secrets never reach the wrong phone.
- `server/words.js` handles spelling: the dictionary, corrections, and when two words count as the same. `words.txt` holds everyday words and names, and `rare-words.txt` the unusual ones.
- `server/index.js` serves the page, keeps everyone connected, and stores voice clues while the round lasts.
- `server/results.js` sends final scores to the BoredSquad site next door, for players who logged in there. Everyone else plays as a guest, and the game runs fine without the site.
- `public/play.js` is the main screen. `public/app.js` ties the screens together.

`npm test` runs the tests for the server files.

## Credits

The word lists come from [SCOWL and VarCon](http://wordlist.aspell.net) by Kevin Atkinson, and ENABLE by Alan Beale and M. Cooper, which is in the public domain. The fonts are Dela Gothic One and Gabarito. The page uses Preact, htm and uqr. Their licences are in the `licenses` folder.
