# Replaying desktop Portal 2 in the web port

The desktop game's own demos hold every tick's user command (view angles, buttons, movement) and the view the game produced. The web
port replays those commands and compares where the player ends up; drift means a bug in movement or in a map's scripts.

## Recording (desktop Portal 2)

`p2web_record.cfg` is installed in `steamapps/common/Portal 2/portal2/cfg/`. In the desktop game:

1. Enable the developer console (Options > Keyboard/Mouse > Allow Developer Console), open it with the `~` key.
2. Start the map: `map sp_a1_intro1` (or start a new game).
3. As soon as it loads, type `exec p2web_record` in the console.
4. Play normally. At each level change Portal 2 starts the next demo file by itself (`p2web_2.dem`, `p2web_3.dem`, ...); those start
   exactly at the map's load, which is what the replay needs.
5. Type `stop` when done.

The demos are in `steamapps/common/Portal 2/portal2/` (`p2web.dem`, `p2web_2.dem`, ...). Keep the game's settings default; the
recording carries the inputs, so mouse sensitivity doesn't matter.

## Replaying (web port)

```
node tools/p2/demo/demo.mjs ".../portal2/p2web_2.dem" logs/demo/p2web_2.json
tools/p2/drive/start.sh <the map the demo shows>
node tools/p2/demo/replay.mjs logs/demo/p2web_2.json
```

`replay.mjs` prints the first command where the web player is more than 8 units from the desktop player (or the view turns
differently) and writes the full comparison to `logs/demo/p2web_2.replay.json`.
